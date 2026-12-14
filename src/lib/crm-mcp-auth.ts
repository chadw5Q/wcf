import { timingSafeEqualStr } from './auth';
import { getServerEnv } from './server-env';

/**
 * Who may call the CRM MCP endpoint (`/api/mcp`). This file is the only place that knows how a
 * caller proves it, so OAuth can be added here later without touching the route or the tools.
 */

/** Shorter tokens are ignored and the endpoint stays off. `openssl rand -hex 32` gives 64 characters. */
export const MIN_MCP_TOKEN_LENGTH = 32;

export interface McpPrincipal {
  kind: 'token';
}

function configuredToken(): string | undefined {
  const token = getServerEnv('CRM_MCP_TOKEN');
  if (!token) return undefined;
  if (token.length < MIN_MCP_TOKEN_LENGTH) {
    console.warn(`[crm-mcp] CRM_MCP_TOKEN is shorter than ${MIN_MCP_TOKEN_LENGTH} characters, so /api/mcp is off.`);
    return undefined;
  }
  return token;
}

/** False until `CRM_MCP_TOKEN` is set. The route answers 404 while this is false. */
export function mcpEnabled(): boolean {
  return Boolean(configuredToken());
}

/** The caller, or null when the `Authorization: Bearer` token is missing or wrong. */
export function authenticateMcpRequest(request: Request): { principal: McpPrincipal } | null {
  const expected = configuredToken();
  if (!expected) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('Authorization') ?? '');
  if (!match || !timingSafeEqualStr(match[1], expected)) return null;
  return { principal: { kind: 'token' } };
}
