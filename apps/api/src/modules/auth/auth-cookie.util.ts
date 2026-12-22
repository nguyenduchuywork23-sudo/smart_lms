import { Response } from 'express';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_ACCESS_MAX_AGE_SEC,
  AUTH_REFRESH_COOKIE_NAME,
  AUTH_REFRESH_MAX_AGE_SEC,
} from '@smart-lms/shared';

export function shouldUseSecureCookies(): boolean {
  if (process.env.COOKIE_SECURE === 'true') {
    return true;
  }
  if (process.env.COOKIE_SECURE === 'false') {
    return false;
  }
  return process.env.NODE_ENV === 'production';
}

/**
 * MANDATORY CONSTRAINT #3 (Dual Cookie Sync for Next.js 14 Middleware & RSC):
 * Sets BOTH:
 * 1. slms_rt: HttpOnly; SameSite=Lax; Path=/api/v1/auth; Max-Age=604800
 * 2. slms_at: HttpOnly; SameSite=Lax; Path=/; Max-Age=900
 */
export function setDualAuthCookies(
  res: Response,
  accessToken: string,
  refreshTokenCookieValue: string,
): void {
  const secure = shouldUseSecureCookies();

  res.cookie(AUTH_REFRESH_COOKIE_NAME, refreshTokenCookieValue, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api/v1/auth',
    maxAge: AUTH_REFRESH_MAX_AGE_SEC * 1000,
  });

  res.cookie(AUTH_ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: AUTH_ACCESS_MAX_AGE_SEC * 1000,
  });
}

export const OAUTH_STATE_COOKIE_NAME = 'slms_oauth_state';
export const OAUTH_STATE_TTL_SECONDS = 300;

export function setOAuthStateCookie(res: Response, browserNonce: string): void {
  res.cookie(OAUTH_STATE_COOKIE_NAME, browserNonce, {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: 'lax',
    path: '/api/v1/auth/oauth',
    maxAge: OAUTH_STATE_TTL_SECONDS * 1000,
  });
}

export function clearOAuthStateCookie(res: Response): void {
  res.clearCookie(OAUTH_STATE_COOKIE_NAME, {
    httpOnly: true,
    secure: shouldUseSecureCookies(),
    sameSite: 'lax',
    path: '/api/v1/auth/oauth',
  });
}

export function clearDualAuthCookies(res: Response): void {
  const secure = shouldUseSecureCookies();

  res.clearCookie(AUTH_REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api/v1/auth',
  });

  res.clearCookie(AUTH_ACCESS_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
  });
}
