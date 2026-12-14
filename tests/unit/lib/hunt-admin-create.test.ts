import { describe, it, expect } from 'vitest';
import {
  buildAdminReservation,
  parseAdminReservationBody,
} from '../../../src/lib/hunt-admin-create';
import { huntPartyOutstanding } from '../../../src/lib/deposits';
import { getReservation } from '../../../src/lib/hunt-reservations';
import { POST } from '../../../src/pages/api/admin/hunt-create';

const lead = {
  firstName: 'Allen',
  lastName: 'Wright',
  email: 'allen@example.com',
  phone: '5155550100',
  state: 'ia',
};
const blank = { firstName: '', lastName: '', email: '', phone: '', state: '' };

function body(over: Record<string, unknown> = {}) {
  return {
    huntYear: 2026,
    preferredWeek: 'Gun season, Dec 5–13',
    hunters: [lead, blank, blank, blank],
    totalHuntCost: '$8,000',
    totalDeposit: '3000',
    depositPaid: true,
    depositMethod: 'venmo',
    depositPaidOn: '2026-10-02',
    depositRef: 'Reserved Buck - Week 1 Gun 2026',
    balancePaid: false,
    ...over,
  };
}

function build(over: Record<string, unknown> = {}) {
  const p = parseAdminReservationBody(body(over));
  if (!p.ok) throw new Error(p.error);
  const b = buildAdminReservation(p.input);
  if (!b.ok) throw new Error(b.error);
  return b.reservation;
}

function memoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      store.set(k, v);
    },
  } as unknown as KVNamespace;
}

describe('admin-entered hunt reservations', () => {
  it('records a custom price and a deposit paid by Venmo', () => {
    const r = build();
    expect(r.hunters).toHaveLength(1);
    expect(r.hunters[0]!.state).toBe('IA');
    expect(r.preferredWeek).toBe('Gun season, Dec 5–13');
    expect(r).toMatchObject({
      pricingModel: 'group_flat',
      totalHuntCost: 8000,
      totalDeposit: 3000,
      balanceDue: 5000,
      status: 'deposit_paid',
    });
    expect(r.hunterPayments[0]).toMatchObject({
      depositPaid: true,
      depositMethod: 'venmo',
      depositRef: 'Reserved Buck - Week 1 Gun 2026',
      balancePaid: false,
    });
    expect(r.hunterPayments[0]!.depositPaidAt?.startsWith('2026-10-02')).toBe(true);
    expect(huntPartyOutstanding(r)).toBe(5000);
  });

  it('lead pays for the whole party; other hunters owe nothing', () => {
    const r = build({
      hunters: [lead, { ...lead, firstName: 'Sam', email: 'sam@example.com' }, blank, blank],
    });
    expect(r.hunterCount).toBe(2);
    expect(r.hunterPayments.every((p) => p.depositPaid)).toBe(true);
    expect(huntPartyOutstanding(r)).toBe(5000);
  });

  it('paid in full marks both deposit and balance, leaving nothing outstanding', () => {
    const r = build({ depositPaid: false, balancePaid: true, balanceMethod: 'check' });
    expect(r.status).toBe('balance_paid');
    expect(r.hunterPayments[0]).toMatchObject({ depositMethod: 'check', balanceMethod: 'check' });
    expect(huntPartyOutstanding(r)).toBe(0);
  });

  it('nothing paid yet stays a draft with the full price outstanding', () => {
    const r = build({ depositPaid: false });
    expect(r.status).toBe('draft');
    expect(huntPartyOutstanding(r)).toBe(8000);
  });

  it('explains what is missing', () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ hunters: [blank] }, /lead hunter/i],
      [{ hunters: [{ ...lead, phone: '' }] }, /lead hunter needs/i],
      [{ hunters: [lead, { ...blank, firstName: 'Sam' }] }, /Hunter 2 needs/],
      [{ totalHuntCost: '' }, /total price/i],
      [{ totalDeposit: '9000' }, /deposit must be/i],
      [{ depositMethod: '' }, /how the deposit/i],
      [{ preferredWeek: ' ' }, /week/i],
    ];
    for (const [over, re] of cases) {
      const p = parseAdminReservationBody(body(over));
      expect(p.ok).toBe(false);
      if (!p.ok) expect(p.error).toMatch(re);
    }
  });

  it('POST /api/admin/hunt-create saves the reservation', async () => {
    const kv = memoryKv();
    const res = await POST({
      request: new Request('http://localhost/api/admin/hunt-create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body()),
      }),
      locals: { runtime: { env: { HUNT_KV: kv } } },
    } as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(200);
    const { reservationId } = (await res.json()) as { reservationId: string };
    const saved = await getReservation(kv, reservationId);
    expect(saved?.hunters[0]!.lastName).toBe('Wright');
    expect(saved?.status).toBe('deposit_paid');
  });

  it('POST /api/admin/hunt-create rejects an incomplete form', async () => {
    const res = await POST({
      request: new Request('http://localhost/api/admin/hunt-create', {
        method: 'POST',
        body: JSON.stringify(body({ hunters: [] })),
      }),
      locals: { runtime: { env: { HUNT_KV: memoryKv() } } },
    } as unknown as Parameters<typeof POST>[0]);
    expect(res.status).toBe(400);
  });
});
