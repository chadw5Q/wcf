import { defineMiddleware } from 'astro:middleware';
import {
  ADMIN_SESSION_COOKIE,
  getSessionSigningSecret,
  verifyAdminSessionToken,
} from './lib/auth';
import {
  CF_ACCESS_COOKIE,
  getCfAccessConfig,
  isSameOriginRequest,
  readCfAccessToken,
  verifyCfAccessJwt,
} from './lib/cf-access';
import {
  HUNT_SESSION_COOKIE,
  getHuntSessionSigningSecret,
  requiresHuntSession,
  verifyHuntSessionToken,
} from './lib/hunt-auth';

function normalizePath(pathname: string): string {
  const p = pathname.replace(/\/+$/, '') || '/';
  return p;
}

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export const onRequest = defineMiddleware(async (context, next) => {
  const path = normalizePath(context.url.pathname);
  const isAdminPage = path === '/admin' || path.startsWith('/admin/');
  const isAdminApi = path.startsWith('/api/admin/');

  if (isAdminPage || isAdminApi) {
    if (isAdminApi && !isSameOriginRequest(context.request, context.url.origin)) {
      return jsonError('Forbidden', 403);
    }

    const access = getCfAccessConfig();
    if (access) {
      const token = readCfAccessToken(
        context.request.headers,
        context.cookies.get(CF_ACCESS_COOKIE)?.value
      );
      const email = await verifyCfAccessJwt(token, access);
      if (!email) {
        return isAdminApi ? jsonError('Unauthorized', 401) : new Response('Forbidden', { status: 403 });
      }
      context.locals.adminEmail = email;
      if (path === '/admin/login') return context.redirect('/admin');
      if (path === '/api/admin/login') return jsonError('Password login is disabled', 404);
      return next();
    }

    if (path === '/admin/login' || path === '/api/admin/login' || path === '/api/admin/logout') {
      return next();
    }

    const secret = getSessionSigningSecret();
    const token = context.cookies.get(ADMIN_SESSION_COOKIE)?.value;
    if (!secret || !(await verifyAdminSessionToken(token, secret))) {
      return isAdminApi ? jsonError('Unauthorized', 401) : context.redirect('/admin/login');
    }
  }

  if (requiresHuntSession(path)) {
    const huntSecret = getHuntSessionSigningSecret();
    const huntToken = context.cookies.get(HUNT_SESSION_COOKIE)?.value;
    if (!huntSecret || !(await verifyHuntSessionToken(huntToken, huntSecret))) {
      const login = new URL('/hunt/login', context.url);
      login.searchParams.set('return', path + context.url.search);
      return context.redirect(login.pathname + login.search);
    }
  }

  return next();
});
