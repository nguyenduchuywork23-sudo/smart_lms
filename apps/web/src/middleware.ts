import { NextRequest, NextResponse } from 'next/server';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_ACCESS_MAX_AGE_SEC,
  AUTH_REFRESH_COOKIE_NAME,
  type AuthLoginResponse,
  type JwtAccessPayload,
} from '@smart-lms/shared';
import { evaluateRouteAccess, verifyEdgeAccessToken } from './lib/auth-edge';

interface RefreshAttemptResult {
  claims: JwtAccessPayload | null;
  accessToken?: string;
  setCookieHeaders: string[];
}

async function tryRefreshViaEdge(refreshCookieValue: string): Promise<RefreshAttemptResult> {
  const apiBase = (
    process.env.INTERNAL_API_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://localhost:4000/api/v1'
  ).replace(/\/$/, '');

  try {
    const res = await fetch(`${apiBase}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_REFRESH_COOKIE_NAME}=${refreshCookieValue}`,
      },
      body: JSON.stringify({ refreshToken: refreshCookieValue }),
      cache: 'no-store',
    });

    if (!res.ok) {
      return { claims: null, setCookieHeaders: [] };
    }

    const body = (await res.json()) as Partial<AuthLoginResponse>;
    const nextAccessToken =
      typeof body.accessToken === 'string' ? body.accessToken : undefined;
    const claims = await verifyEdgeAccessToken(nextAccessToken);

    const setCookieHeaders =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];

    return {
      claims,
      accessToken: nextAccessToken,
      setCookieHeaders,
    };
  } catch {
    return { claims: null, setCookieHeaders: [] };
  }
}

function attachRefreshedCookies(
  response: NextResponse,
  refreshed: RefreshAttemptResult | null,
): NextResponse {
  if (!refreshed) {
    return response;
  }

  for (const rawSetCookie of refreshed.setCookieHeaders) {
    response.headers.append('set-cookie', rawSetCookie);
  }

  if (refreshed.accessToken && refreshed.setCookieHeaders.length === 0) {
    response.cookies.set(AUTH_ACCESS_COOKIE_NAME, refreshed.accessToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: AUTH_ACCESS_MAX_AGE_SEC,
    });
  }

  return response;
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    pathname === '/api/health'
  ) {
    return NextResponse.next();
  }

  // If server-side guard detected a revoked/locked session (401) and redirected to /login?sessionExpired=1,
  // clear the stale slms_at cookie immediately instead of redirecting back into the portal!
  if (
    pathname === '/login' &&
    request.nextUrl.searchParams.get('sessionExpired') === '1'
  ) {
    const clearRes = NextResponse.next();
    clearRes.cookies.delete(AUTH_ACCESS_COOKIE_NAME);
    return clearRes;
  }

  const accessToken = request.cookies.get(AUTH_ACCESS_COOKIE_NAME)?.value;
  let claims = await verifyEdgeAccessToken(accessToken);
  let refreshed: RefreshAttemptResult | null = null;

  if (!claims) {
    const refreshToken = request.cookies.get(AUTH_REFRESH_COOKIE_NAME)?.value;
    if (refreshToken) {
      refreshed = await tryRefreshViaEdge(refreshToken);
      claims = refreshed.claims;
    }
  }

  const decision = evaluateRouteAccess(pathname, claims);
  if (decision.action === 'redirect') {
    const targetUrl = new URL(decision.destination, request.url);
    const redirectRes = NextResponse.redirect(targetUrl);
    return attachRefreshedCookies(redirectRes, refreshed);
  }

  const requestHeaders = new Headers(request.headers);
  if (claims) {
    requestHeaders.set('x-slms-user-id', claims.sub);
    requestHeaders.set('x-slms-user-role', claims.role);
  }

  const nextRes = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  return attachRefreshedCookies(nextRes, refreshed);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
