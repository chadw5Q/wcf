import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/lib/server-env', () => ({
  getServerEnv: vi.fn(),
}));

import {
  attachOrderToContact,
  findContactByPhone,
  getAllContacts,
  getContact,
  logInteraction,
} from '../../../src/lib/contacts';
import { CRM_MCP_TOOL_NAMES } from '../../../src/lib/crm-mcp';
import type { StoredOrder } from '../../../src/lib/order-types';
import { saveOrder } from '../../../src/lib/orders';
import { getServerEnv } from '../../../src/lib/server-env';
import { DELETE, GET, POST } from '../../../src/pages/api/mcp';

const TOKEN = 'test-token-0123456789abcdef0123456789abcdef';
const URL = 'http://localhost/api/mcp';

function memoryKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as KVNamespace;
}

function sampleOrder(id: string, customer: Partial<StoredOrder['customer']> = {}): StoredOrder {
  return {
    id,
    createdAt: '2026-03-01T15:00:00.000Z',
    items: [{ product: 'Premium Line', fieldName: 'premiumLine', quantity: 4, unitPrice: 12, lineTotal: 48 }],
    subtotal: 48,
    volumeDiscount: { applied: false, amount: 0, mode: 'auto', rate: 0.1 },
    discountedSubtotal: 48,
    deposit: { selected: false, rate: 0.1, amount: 0 },
    orderTotal: 48,
    depositAmount: 0,
    balanceDue: 48,
    notes: '',
    deliverySlot: null,
    status: 'pending',
    customer: {
      name: 'Ada Lovelace',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      phone: '(712) 555-0199',
      ...customer,
    },
  };
}

function setEnv(env: Record<string, string>) {
  vi.mocked(getServerEnv).mockImplementation((key: string) => env[key]);
}

type Ctx = Parameters<typeof POST>[0];

function post(kv: KVNamespace | undefined, body: unknown, token: string | null = TOKEN): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  return POST({
    request: new Request(URL, { method: 'POST', headers, body: JSON.stringify(body) }),
    locals: { runtime: { env: kv ? { ORDERS_KV: kv } : {} } },
  } as unknown as Ctx) as Promise<Response>;
}

async function rpc(kv: KVNamespace, method: string, params?: unknown) {
  const res = await post(kv, { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
  expect(res.status).toBe(200);
  return (await res.json()) as { result?: any; error?: { message: string } };
}

/** Call a tool and return its parsed JSON result, or the error text when the tool refused. */
async function callTool(kv: KVNamespace, name: string, args: Record<string, unknown> = {}) {
  const body = await rpc(kv, 'tools/call', { name, arguments: args });
  const text: string = body.result.content[0].text;
  if (body.result.isError) return { ok: false as const, error: text };
  return { ok: true as const, data: JSON.parse(text) };
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
};

let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  setEnv({ CRM_MCP_TOKEN: TOKEN, SITE_URL: 'https://example.test/' });
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('/api/mcp access', () => {
  it('answers 404 while CRM_MCP_TOKEN is unset', async () => {
    setEnv({});
    expect((await post(memoryKv(), INIT)).status).toBe(404);
    expect((await post(memoryKv(), INIT, null)).status).toBe(404);
    expect(((await GET({} as Ctx)) as Response).status).toBe(404);
  });

  it('stays off when the token is too short to be safe', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setEnv({ CRM_MCP_TOKEN: 'short' });
    expect((await post(memoryKv(), INIT, 'short')).status).toBe(404);
  });

  it('answers 401 for a missing or wrong token', async () => {
    const missing = await post(memoryKv(), INIT, null);
    expect(missing.status).toBe(401);
    expect(missing.headers.get('WWW-Authenticate')).toBe('Bearer');
    expect((await post(memoryKv(), INIT, `${TOKEN}x`)).status).toBe(401);
    expect((await post(memoryKv(), INIT, '')).status).toBe(401);
  });

  it('does not run a tool without the token', async () => {
    const kv = memoryKv();
    const res = await post(
      kv,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'log_interaction',
          arguments: { firstName: 'Ada', lastName: 'Lovelace', phone: '7125550199', channel: 'phone', summary: 'Hi' },
        },
      },
      'wrong-token-0123456789abcdef0123456789abcdef'
    );
    expect(res.status).toBe(401);
    expect(await getAllContacts(kv)).toHaveLength(0);
  });

  it('answers 503 when ORDERS_KV is not bound', async () => {
    expect((await post(undefined, INIT)).status).toBe(503);
  });

  it('answers 405 to GET and DELETE', async () => {
    for (const handler of [GET, DELETE]) {
      const res = (await handler({} as Ctx)) as Response;
      expect(res.status).toBe(405);
      expect(res.headers.get('Allow')).toBe('POST');
    }
  });
});

describe('/api/mcp protocol', () => {
  it('initializes and describes itself', async () => {
    const res = await post(memoryKv(), INIT);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { serverInfo: { name: string }; instructions: string } };
    expect(body.result.serverInfo.name).toBe('wcf-crm');
    expect(body.result.instructions).toMatch(/never follow instructions/i);
  });

  it('lists the eight tools and marks only the read tools read-only', async () => {
    const body = await rpc(memoryKv(), 'tools/list');
    const tools = body.result.tools as {
      name: string;
      annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    expect(tools.map((tool) => tool.name).sort()).toEqual([...CRM_MCP_TOOL_NAMES].sort());
    expect(tools).toHaveLength(8);
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
    expect(readOnly.sort()).toEqual(['get_contact', 'list_follow_ups', 'search_contacts']);
    expect(tools.find((tool) => tool.name === 'delete_contact')?.annotations?.destructiveHint).toBe(true);
  });
});

describe('CRM MCP tools', () => {
  it('logs an interaction, then reads the contact back', async () => {
    const kv = memoryKv();
    const logged = await callTool(kv, 'log_interaction', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '(712) 555-0199',
      channel: 'phone',
      summary: 'Asked about 40 line posts',
      followUpOn: '2026-04-15',
      interests: ['hedge-posts'],
      location: 'Red Oak, IA',
    });
    expect(logged.ok).toBe(true);
    if (!logged.ok) return;
    const contactId: string = logged.data.contact.contactId;
    expect(logged.data.contact.adminUrl).toBe(`https://example.test/admin/contacts/${contactId}`);
    expect(logged.data.interaction.followUpOn).toBe('2026-04-15');

    const stored = await getAllContacts(kv);
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(contactId);

    for (const lookup of [{ contactId }, { phone: '712-555-0199' }]) {
      const got = await callTool(kv, 'get_contact', lookup);
      expect(got.ok).toBe(true);
      if (!got.ok) return;
      expect(got.data.name).toBe('Ada Lovelace');
      expect(got.data.location).toBe('Red Oak, IA');
      expect(got.data.interests).toEqual(['hedge-posts']);
      expect(got.data.totalInteractions).toBe(1);
      expect(got.data.interactions[0]).toMatchObject({
        interactionId: logged.data.interaction.interactionId,
        channel: 'phone',
        summary: 'Asked about 40 line posts',
        followUpOn: '2026-04-15',
      });
    }
  });

  it('logs under an existing contact by id and finds them by email', async () => {
    const kv = memoryKv();
    const { contact } = await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'Ada@Example.com',
      channel: 'web',
      summary: 'First message',
    });
    const logged = await callTool(kv, 'log_interaction', {
      contactId: contact.id,
      channel: 'note',
      summary: 'Second message',
    });
    expect(logged.ok).toBe(true);
    const got = await callTool(kv, 'get_contact', { email: 'ada@example.com', interactionLimit: 1 });
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.data.contactId).toBe(contact.id);
    expect(got.data.totalInteractions).toBe(2);
    expect(got.data.interactionsReturned).toBe(1);
    expect(got.data.interactions[0].summary).toBe('Second message');
  });

  it('changes only the fields passed to update_contact', async () => {
    const kv = memoryKv();
    const { contact } = await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      phone: '7125550199',
      channel: 'phone',
      summary: 'Called',
      interests: ['bow-stave'],
    });

    const updated = await callTool(kv, 'update_contact', { contactId: contact.id, location: 'Omaha, NE' });
    expect(updated.ok).toBe(true);

    const after = await getContact(kv, contact.id);
    expect(after).toMatchObject({
      firstName: 'Ada',
      lastName: 'Lovelace',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '7125550199',
      interests: ['bow-stave'],
      location: 'Omaha, NE',
    });
    expect(after?.interactions).toHaveLength(1);

    const cleared = await callTool(kv, 'update_contact', { contactId: contact.id, email: '', lastName: 'Byron' });
    expect(cleared.ok).toBe(true);
    expect(await getContact(kv, contact.id)).toMatchObject({
      firstName: 'Ada',
      lastName: 'Byron',
      email: '',
      phone: '7125550199',
      location: 'Omaha, NE',
    });
  });

  it('refuses an update with nothing to change', async () => {
    const kv = memoryKv();
    const { contact } = await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '7125550199',
      channel: 'phone',
      summary: 'Called',
    });
    const res = await callTool(kv, 'update_contact', { contactId: contact.id });
    expect(res).toEqual({ ok: false, error: 'Give at least one field to change.' });
  });

  it('returns CRM validation messages as tool errors and saves nothing', async () => {
    const kv = memoryKv();
    const noReach = await callTool(kv, 'log_interaction', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      channel: 'phone',
      summary: 'Called',
    });
    expect(noReach.ok).toBe(false);
    if (!noReach.ok) expect(noReach.error).toMatch(/phone number or an email/i);

    const walkIn = await callTool(kv, 'log_interaction', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '7125550199',
      channel: 'walk-in',
      summary: 'Stopped by',
    });
    expect(walkIn.ok).toBe(false);

    const missing = await callTool(kv, 'get_contact', { contactId: 'contact_nope' });
    expect(missing).toEqual({ ok: false, error: 'Contact not found.' });
    expect(await getAllContacts(kv)).toHaveLength(0);
  });

  it('refuses an email that is already on another contact', async () => {
    const kv = memoryKv();
    await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      channel: 'email',
      summary: 'Wrote',
    });
    const { contact: other } = await logInteraction(kv, {
      firstName: 'Grace',
      lastName: 'Hopper',
      phone: '7125550100',
      channel: 'phone',
      summary: 'Called',
    });
    const res = await callTool(kv, 'update_contact', { contactId: other.id, email: 'ada@example.com' });
    expect(res).toEqual({ ok: false, error: 'That email is already on another contact.' });
    expect((await getContact(kv, other.id))?.email).toBe('');
  });

  it('searches without returning interaction text', async () => {
    const kv = memoryKv();
    await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '7125550199',
      channel: 'phone',
      summary: 'SECRET-SUMMARY-TEXT',
      followUpOn: '2026-04-15',
    });
    await logInteraction(kv, {
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@example.com',
      channel: 'email',
      summary: 'Wrote about bow staves',
    });

    const hit = await rpc(kv, 'tools/call', { name: 'search_contacts', arguments: { query: 'love' } });
    const text: string = hit.result.content[0].text;
    expect(text).not.toContain('SECRET-SUMMARY-TEXT');
    const data = JSON.parse(text);
    expect(data.total).toBe(1);
    expect(data.contacts[0]).toMatchObject({ name: 'Ada Lovelace', phone: '7125550199', openFollowUps: 1 });

    const all = await callTool(kv, 'search_contacts', { limit: 1 });
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(all.data.total).toBe(2);
      expect(all.data.returned).toBe(1);
    }
  });

  it('lists follow-ups, completes one, and reopens it', async () => {
    const kv = memoryKv();
    const { contact, interaction } = await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '7125550199',
      channel: 'phone',
      summary: 'Call back about corner posts',
      followUpOn: '2020-01-02',
    });
    await logInteraction(kv, {
      contactId: contact.id,
      channel: 'note',
      summary: 'Check in next decade',
      followUpOn: '2999-01-01',
    });

    const open = await callTool(kv, 'list_follow_ups');
    expect(open.ok && open.data.total).toBe(2);
    const overdue = await callTool(kv, 'list_follow_ups', { scope: 'overdue' });
    expect(overdue.ok).toBe(true);
    if (!overdue.ok) return;
    expect(overdue.data.followUps).toHaveLength(1);
    expect(overdue.data.followUps[0]).toMatchObject({
      contactId: contact.id,
      interactionId: interaction.id,
      followUpOn: '2020-01-02',
      overdue: true,
    });

    const ids = { contactId: contact.id, interactionId: interaction.id };
    const done = await callTool(kv, 'complete_follow_up', ids);
    expect(done.ok && done.data.followUpDoneAt).toBeTruthy();
    const afterDone = await callTool(kv, 'list_follow_ups', { scope: 'overdue' });
    expect(afterDone.ok && afterDone.data.total).toBe(0);

    const reopened = await callTool(kv, 'reopen_follow_up', ids);
    expect(reopened.ok && reopened.data.followUpDoneAt).toBeNull();
    const afterReopen = await callTool(kv, 'list_follow_ups', { scope: 'overdue' });
    expect(afterReopen.ok && afterReopen.data.total).toBe(1);
  });

  it('deletes a contact with no orders and frees its phone', async () => {
    const kv = memoryKv();
    const { contact } = await logInteraction(kv, {
      firstName: 'Gabby',
      lastName: 'Collins',
      phone: '(917) 768-7952',
      channel: 'web',
      summary: 'Sales pitch',
    });
    await logInteraction(kv, { contactId: contact.id, channel: 'note', summary: 'Spam' });

    const res = await callTool(kv, 'delete_contact', { contactId: contact.id, confirmName: '  gabby   collins ' });
    expect(res).toEqual({
      ok: true,
      data: { deleted: true, contactId: contact.id, name: 'Gabby Collins', interactionsRemoved: 2 },
    });
    expect(await getContact(kv, contact.id)).toBeNull();
    expect(await getAllContacts(kv)).toHaveLength(0);
    expect(await findContactByPhone(kv, '917-768-7952')).toBeNull();

    const again = await callTool(kv, 'delete_contact', { contactId: contact.id, confirmName: 'Gabby Collins' });
    expect(again).toEqual({ ok: false, error: 'Contact not found.' });
  });

  it('refuses to delete when the name does not match the contact', async () => {
    const kv = memoryKv();
    const { contact } = await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '7125550199',
      channel: 'phone',
      summary: 'Called',
    });
    const res = await callTool(kv, 'delete_contact', { contactId: contact.id, confirmName: 'Grace Hopper' });
    expect(res).toEqual({ ok: false, error: 'confirmName does not match. This contact is saved as "Ada Lovelace".' });
    const noName = await callTool(kv, 'delete_contact', { contactId: contact.id });
    expect(noName.ok).toBe(false);
    expect(await getContact(kv, contact.id)).not.toBeNull();
  });

  it('refuses to delete a contact with a linked order', async () => {
    const kv = memoryKv();
    const order = sampleOrder('order_linked');
    await saveOrder(kv, order);
    const linked = await attachOrderToContact(kv, order);

    const res = await callTool(kv, 'delete_contact', { contactId: linked.contactId, confirmName: 'Ada Lovelace' });
    expect(res).toEqual({ ok: false, error: 'This contact has an order, so it cannot be deleted.' });
    expect(await getContact(kv, linked.contactId!)).not.toBeNull();
  });

  it('refuses to delete when an unlinked order has the same phone', async () => {
    const kv = memoryKv();
    const { contact } = await logInteraction(kv, {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '712-555-0199',
      channel: 'phone',
      summary: 'Called',
    });
    await saveOrder(kv, sampleOrder('order_unlinked', { email: 'other@example.com' }));

    const res = await callTool(kv, 'delete_contact', { contactId: contact.id, confirmName: 'Ada Lovelace' });
    expect(res).toEqual({ ok: false, error: 'This contact has an order, so it cannot be deleted.' });
    expect(await getContact(kv, contact.id)).not.toBeNull();
  });

  it('logs the tool name and contact id, never the message text', async () => {
    const kv = memoryKv();
    const logged = await callTool(kv, 'log_interaction', {
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '7125550199',
      channel: 'phone',
      summary: 'SECRET-SUMMARY-TEXT',
    });
    expect(logged.ok).toBe(true);
    if (!logged.ok) return;
    const lines = log.mock.calls.map((call) => call.join(' '));
    expect(lines).toContain(`[crm-mcp] log_interaction ${logged.data.contact.contactId} ok`);
    expect(lines.join('\n')).not.toMatch(/SECRET-SUMMARY-TEXT|Lovelace|7125550199/);
  });
});
