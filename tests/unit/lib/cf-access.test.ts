import { describe, it, expect, beforeAll } from 'vitest';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from 'jose';
import {
  isSameOriginRequest,
  normalizeTeamDomain,
  parseEmailList,
  readCfAccessToken,
  verifyCfAccessJwt,
  type CfAccessConfig,
} from '../../../src/lib/cf-access';

const TEAM = 'wcf-test.cloudflareaccess.com';
const AUD = 'test-aud-tag';

let privateKey: CryptoKey;
let keys: JWTVerifyGetKey;

async function sign(
  claims: Record<string, unknown>,
  opts: { iss?: string; aud?: string; exp?: string } = {}
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(opts.iss ?? `https://${TEAM}`)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(privateKey);
}

const config = (allowedEmails: string[] = []): CfAccessConfig => ({
  teamDomain: TEAM,
  aud: AUD,
  allowedEmails,
});

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  const jwk = await exportJWK(pair.publicKey);
  keys = createLocalJWKSet({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256' }] });
});

describe('verifyCfAccessJwt', () => {
  it('returns the lowercased email for a valid token', async () => {
    const token = await sign({ email: 'CChadWW@gmail.com' });
    expect(await verifyCfAccessJwt(token, config(), keys)).toBe('cchadww@gmail.com');
  });

  it('rejects a missing token', async () => {
    expect(await verifyCfAccessJwt(undefined, config(), keys)).toBeNull();
  });

  it('rejects the wrong audience', async () => {
    const token = await sign({ email: 'a@b.com' }, { aud: 'other-app' });
    expect(await verifyCfAccessJwt(token, config(), keys)).toBeNull();
  });

  it('rejects the wrong issuer', async () => {
    const token = await sign({ email: 'a@b.com' }, { iss: 'https://evil.cloudflareaccess.com' });
    expect(await verifyCfAccessJwt(token, config(), keys)).toBeNull();
  });

  it('rejects an expired token', async () => {
    const token = await sign({ email: 'a@b.com' }, { exp: '-1m' });
    expect(await verifyCfAccessJwt(token, config(), keys)).toBeNull();
  });

  it('rejects a token signed by another key', async () => {
    const other = await generateKeyPair('RS256');
    const token = await new SignJWT({ email: 'a@b.com' })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD)
      .setExpirationTime('1h')
      .sign(other.privateKey);
    expect(await verifyCfAccessJwt(token, config(), keys)).toBeNull();
  });

  it('rejects a token with no email (service token)', async () => {
    const token = await sign({ common_name: 'svc' });
    expect(await verifyCfAccessJwt(token, config(), keys)).toBeNull();
  });

  it('enforces ADMIN_EMAILS when set', async () => {
    const token = await sign({ email: 'stranger@gmail.com' });
    expect(await verifyCfAccessJwt(token, config(['cchadww@gmail.com']), keys)).toBeNull();
    const ok = await sign({ email: 'cchadww@gmail.com' });
    expect(await verifyCfAccessJwt(ok, config(['cchadww@gmail.com']), keys)).toBe('cchadww@gmail.com');
  });
});

describe('helpers', () => {
  it('parseEmailList trims, lowercases, and drops blanks', () => {
    expect(parseEmailList(' A@b.com, ,c@D.com ')).toEqual(['a@b.com', 'c@d.com']);
    expect(parseEmailList(undefined)).toEqual([]);
  });

  it('normalizeTeamDomain strips scheme and trailing slash', () => {
    expect(normalizeTeamDomain('https://wcf.cloudflareaccess.com/')).toBe('wcf.cloudflareaccess.com');
  });

  it('readCfAccessToken prefers the header over the cookie', () => {
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': 'from-header' });
    expect(readCfAccessToken(h, 'from-cookie')).toBe('from-header');
    expect(readCfAccessToken(new Headers(), 'from-cookie')).toBe('from-cookie');
    expect(readCfAccessToken(new Headers(), undefined)).toBeUndefined();
  });

  it('isSameOriginRequest blocks cross-site POSTs only', () => {
    const site = 'https://williamscreekfarms.com';
    const post = (origin?: string) =>
      new Request(`${site}/api/admin/update-order`, {
        method: 'POST',
        headers: origin ? { Origin: origin } : {},
      });
    expect(isSameOriginRequest(post(site), site)).toBe(true);
    expect(isSameOriginRequest(post(), site)).toBe(true);
    expect(isSameOriginRequest(post('https://evil.example'), site)).toBe(false);
    expect(isSameOriginRequest(new Request(`${site}/api/admin/x`), site)).toBe(true);
  });
});
