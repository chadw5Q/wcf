import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../src/lib/server-env', () => ({
  getServerEnv: vi.fn(),
}));

const createCheckoutSession = vi.fn();

vi.mock('../../../src/lib/stripe', () => ({
  createCheckoutSession: (...args: unknown[]) => createCheckoutSession(...args),
  stripeErrorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const publishNtfy = vi.fn();

vi.mock('../../../src/lib/ntfy', () => ({
  publishNtfyNotification: (...args: unknown[]) => publishNtfy(...args),
}));

import { getServerEnv } from '../../../src/lib/server-env';
import { POST } from '../../../src/pages/api/hunt-reserve';

function memoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  } as unknown as KVNamespace;
}

function jsonRequest(body: unknown, origin = 'http://localhost:4321') {
  return new Request('http://localhost/api/hunt-reserve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
  });
}

const validHunter = {
  firstName: 'Ann',
  lastName: 'Hunter',
  email: 'ann@example.com',
  phone: '7125550100',
  state: 'IA',
};

describe('POST /api/hunt-reserve', () => {
  beforeEach(() => {
    createCheckoutSession.mockReset();
    publishNtfy.mockReset();
    vi.mocked(getServerEnv).mockImplementation((key: string) =>
      key === 'STRIPE_SECRET_KEY' ? 'sk_test_fake' : undefined
    );
    createCheckoutSession.mockResolvedValue({
      id: 'cs_test_abc',
      url: 'https://checkout.stripe.test/pay',
    });
  });

  it('returns 400 when hunter email is invalid', async () => {
    const kv = memoryKv();
    const res = await POST({
      request: jsonRequest({
        hunters: [{ ...validHunter, email: 'not-an-email' }],
        huntYear: 2027,
        preferredWeek: 'w2',
        mealPackage: false,
        notes: null,
      }),
      locals: { runtime: { env: { HUNT_KV: kv } } },
    } as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('returns 200 with reservationId and stripeUrl; card fee baked into unit price', async () => {
    const kv = memoryKv();
    const res = await POST({
      request: jsonRequest({
        hunters: [validHunter],
        huntYear: 2028,
        preferredWeek: 'w2',
        mealPackage: true,
        notes: 'Corner bunk please',
        payRail: 'card',
      }),
      locals: { runtime: { env: { HUNT_KV: kv } } },
    } as Parameters<typeof POST>[0]);

    expect(res.status).toBe(200);
    const json = (await res.json()) as { reservationId: string; stripeUrl: string; chargeUsd: number };
    expect(json.stripeUrl).toBe('https://checkout.stripe.test/pay');
    expect(json.reservationId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(json.chargeUsd).toBe(2060);

    expect(createCheckoutSession).toHaveBeenCalledTimes(1);
    const [items, opts] = createCheckoutSession.mock.calls[0] as [
      Array<{ price: number; quantity: number }>,
      {
        successUrl: string;
        cancelUrl: string;
        metadata: Record<string, string>;
      },
    ];
    expect(items[0]?.price).toBe(2060);
    expect(items[0]?.quantity).toBe(1);
    expect(opts.successUrl).toContain('/hunt/reserve/confirmed?session_id={CHECKOUT_SESSION_ID}');
    expect(opts.cancelUrl).toBe('http://localhost:4321/hunt/reserve');
    expect(opts.metadata.hunt_checkout_kind).toBe('deposit');
    expect(opts.metadata.hunt_rail).toBe('card');
    expect(opts.metadata.reservation_id).toBe(json.reservationId);
  });

  it('venmo path skips Stripe and returns venmoUrl', async () => {
    const kv = memoryKv();
    const res = await POST({
      request: jsonRequest({
        hunters: [validHunter],
        huntYear: 2028,
        preferredWeek: 'w2',
        mealPackage: false,
        notes: null,
        payRail: 'venmo',
      }),
      locals: { runtime: { env: { HUNT_KV: kv } } },
    } as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { venmoUrl: string; confirmUrl: string; payRail: string };
    expect(json.payRail).toBe('venmo');
    expect(json.venmoUrl).toContain('venmo.com/cchadww');
    expect(json.confirmUrl).toContain('pay=venmo');
    expect(json.venmoUrl).toContain('amount=2000.00');
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(publishNtfy).toHaveBeenCalledTimes(1);
    const push = publishNtfy.mock.calls[0]![0] as { title: string; message: string; click: string };
    expect(push.title).toBe('Hunt deposit by Venmo (check it): Ann Hunter');
    expect(push.message).toContain('$2,000.00 promised by Venmo');
    expect(push.click).toContain('/admin/deposits?list=hunters');
  });

  it('check path skips Stripe and saves a group-priced draft', async () => {
    const kv = memoryKv();
    const res = await POST({
      request: jsonRequest({
        hunters: [validHunter, { ...validHunter, email: 'pal@example.com' }],
        huntYear: 2028,
        preferredWeek: 'w2',
        notes: null,
        payRail: 'check',
      }),
      locals: { runtime: { env: { HUNT_KV: kv } } },
    } as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { reservationId: string; confirmUrl: string; venmoUrl?: string };
    expect(json.confirmUrl).toContain('pay=check');
    expect(json.venmoUrl).toBeUndefined();
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(publishNtfy.mock.calls[0]![0].title).toContain('Hunt deposit by check');
    const saved = JSON.parse((await kv.get(`reservation:${json.reservationId}`)) as string);
    expect(saved.pricingModel).toBe('group_flat');
    expect(saved.totalHuntCost).toBe(9000);
    expect(saved.totalDeposit).toBe(2000);
    expect(saved.balanceDue).toBe(7000);
  });
});
