import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { getServerEnv } from './server-env';

/**
 * Cloudflare Zero Trust Access in front of `/admin*` and `/api/admin*`.
 * When `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are both set, the middleware requires a valid
 * Access JWT and the legacy `ADMIN_PASSWORD` login is disabled. Unset either to fall back to the password.
 */

export const CF_ACCESS_JWT_HEADER = 'Cf-Access-Jwt-Assertion';
export const CF_ACCESS_COOKIE = 'CF_Authorization';
export const CF_ACCESS_LOGOUT_PATH = '/cdn-cgi/access/logout';

export interface CfAccessConfig {
  /** e.g. `wcf.cloudflareaccess.com` (no scheme). */
  teamDomain: string;
  /** Application Audience (AUD) tag from the Access application overview. */
  aud: string;
  /** Lowercased emails; empty means trust the Access policy alone. */
  allowedEmails: string[];
}

export function parseEmailList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function normalizeTeamDomain(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

export function getCfAccessConfig(): CfAccessConfig | null {
  const team = getServerEnv('CF_ACCESS_TEAM_DOMAIN');
  const aud = getServerEnv('CF_ACCESS_AUD');
  if (!team || !aud) return null;
  return {
    teamDomain: normalizeTeamDomain(team),
    aud,
    allowedEmails: parseEmailList(getServerEnv('ADMIN_EMAILS')),
  };
}

const jwksByTeam = new Map<string, JWTVerifyGetKey>();

function getJwks(teamDomain: string): JWTVerifyGetKey {
  let jwks = jwksByTeam.get(teamDomain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    jwksByTeam.set(teamDomain, jwks);
  }
  return jwks;
}

/** Prefer the header Cloudflare injects at the edge; fall back to the browser cookie. */
export function readCfAccessToken(
  headers: Headers,
  cookieValue: string | undefined
): string | undefined {
  return headers.get(CF_ACCESS_JWT_HEADER)?.trim() || cookieValue?.trim() || undefined;
}

/** Returns the authenticated admin email, or null if the token is missing, invalid, or not allowed. */
export async function verifyCfAccessJwt(
  token: string | undefined,
  config: CfAccessConfig,
  keys: JWTVerifyGetKey = getJwks(config.teamDomain)
): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: `https://${config.teamDomain}`,
      audience: config.aud,
    });
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email) return null;
    if (config.allowedEmails.length > 0 && !config.allowedEmails.includes(email)) return null;
    return email;
  } catch {
    return null;
  }
}

/** Blocks cross-site form/fetch POSTs to admin APIs. Requests without an Origin header are allowed. */
export function isSameOriginRequest(request: Request, siteOrigin: string): boolean {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') {
    return true;
  }
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  return origin === siteOrigin;
}
