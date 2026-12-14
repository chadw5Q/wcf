import type { APIRoute } from 'astro';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createCrmMcpServer } from '../../lib/crm-mcp';
import { authenticateMcpRequest, mcpEnabled } from '../../lib/crm-mcp-auth';
import { getOrdersKvFromLocals } from '../../lib/orders-kv';
import { getServerEnv } from '../../lib/server-env';

export const prerender = false;

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function notFound(): Response {
  return new Response('Not found', { status: 404 });
}

function siteUrl(): string {
  return (getServerEnv('SITE_URL') || 'https://williamscreekfarms.com').replace(/\/+$/, '');
}

/**
 * MCP endpoint for the admin Contacts CRM. Stateless: every POST gets a fresh server and
 * transport and is answered in JSON. Off (404) until `CRM_MCP_TOKEN` is set. See docs/crm-mcp-setup.md.
 */
export const POST: APIRoute = async ({ request, locals }) => {
  if (!mcpEnabled()) return notFound();
  const who = authenticateMcpRequest(request);
  if (!who) return json({ error: 'Unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });

  const kv = getOrdersKvFromLocals(locals);
  if (!kv) return json({ error: 'Contacts storage is not configured', details: 'ORDERS_KV binding is missing.' }, 503);

  const server = createCrmMcpServer(kv, { siteUrl: siteUrl() });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
};

/** No server-to-client stream and no sessions to end, which the MCP spec signals with 405. */
const methodNotAllowed: APIRoute = () => {
  if (!mcpEnabled()) return notFound();
  return json({ error: 'Method not allowed' }, 405, { Allow: 'POST' });
};

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
