import { jwtVerify } from 'jose';
import {
  AuthTokenScope,
  GlobalRole,
  type JwtAccessPayload,
} from '@smart-lms/shared';

const DEFAULT_JWT_SECRET = 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure';

export type EdgeRouteDecision =
  | { action: 'allow' }
  | { action: 'redirect'; destination: string };

export function getRoleDefaultPath(role: GlobalRole): string {
  switch (role) {
    case GlobalRole.SYSADMIN:
      return '/sysadmin';
    case GlobalRole.ADMIN:
      return '/admin';
    case GlobalRole.TEACHER:
      return '/teacher';
    case GlobalRole.STUDENT:
      return '/student/dashboard';
  }
}

export function isValidGlobalRole(value: unknown): value is GlobalRole {
  return (
    value === GlobalRole.SYSADMIN ||
    value === GlobalRole.ADMIN ||
    value === GlobalRole.TEACHER ||
    value === GlobalRole.STUDENT
  );
}

export function requiresTwoFactorGate(claims: JwtAccessPayload): boolean {
  const isPrivileged =
    claims.role === GlobalRole.SYSADMIN || claims.role === GlobalRole.ADMIN;
  if (isPrivileged && claims.tfaVerified !== true) {
    return true;
  }
  if (
    claims.scope === AuthTokenScope.TFA_SETUP ||
    claims.scope === AuthTokenScope.TFA_VERIFY
  ) {
    return true;
  }
  if (claims.tfaEnabled === true && claims.tfaVerified !== true) {
    return true;
  }
  return false;
}

export function getTwoFactorGatePath(claims: JwtAccessPayload): '/2fa/setup' | '/2fa/verify' {
  if (claims.scope === AuthTokenScope.TFA_SETUP || !claims.tfaEnabled) {
    return '/2fa/setup';
  }
  return '/2fa/verify';
}

export async function verifyEdgeAccessToken(
  token: string | undefined,
  jwtSecret?: string,
  preAuthSecret?: string,
): Promise<JwtAccessPayload | null> {
  if (!token || token.trim().length === 0) {
    return null;
  }

  const primary = jwtSecret ?? process.env.JWT_SECRET ?? DEFAULT_JWT_SECRET;
  const secondary = preAuthSecret ?? process.env.JWT_PRE_AUTH_SECRET;
  const encoder = new TextEncoder();

  const candidateSecrets =
    secondary && secondary !== primary ? [primary, secondary] : [primary];

  for (const secret of candidateSecrets) {
    try {
      const { payload } = await jwtVerify(token, encoder.encode(secret));
      if (
        typeof payload.sub === 'string' &&
        typeof payload.email === 'string' &&
        isValidGlobalRole(payload.role) &&
        typeof payload.sessionId === 'string' &&
        typeof payload.jti === 'string'
      ) {
        const scopeVal =
          payload.scope === AuthTokenScope.TFA_SETUP ||
          payload.scope === AuthTokenScope.TFA_VERIFY ||
          payload.scope === AuthTokenScope.FULL
            ? payload.scope
            : AuthTokenScope.FULL;

        return {
          sub: payload.sub,
          email: payload.email,
          role: payload.role,
          tfaEnabled: Boolean(payload.tfaEnabled),
          tfaVerified: Boolean(payload.tfaVerified),
          sessionId: payload.sessionId,
          jti: payload.jti,
          scope: scopeVal,
          iat: typeof payload.iat === 'number' ? payload.iat : undefined,
          exp: typeof payload.exp === 'number' ? payload.exp : undefined,
        };
      }
    } catch {
      // Try next secret if configured
    }
  }

  return null;
}

function getRequiredPortalRole(pathname: string): GlobalRole | null {
  if (pathname === '/sysadmin' || pathname.startsWith('/sysadmin/')) {
    return GlobalRole.SYSADMIN;
  }
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return GlobalRole.ADMIN;
  }
  if (pathname === '/teacher' || pathname.startsWith('/teacher/')) {
    return GlobalRole.TEACHER;
  }
  if (pathname === '/student' || pathname.startsWith('/student/')) {
    return GlobalRole.STUDENT;
  }
  return null;
}

export function evaluateRouteAccess(
  pathname: string,
  claims: JwtAccessPayload | null,
): EdgeRouteDecision {
  // Always-public utility routes
  if (
    pathname === '/api/health' ||
    pathname.startsWith('/oauth/callback') ||
    pathname === '/maintenance'
  ) {
    return { action: 'allow' };
  }

  // Root entry redirect
  if (pathname === '/') {
    if (!claims) {
      return { action: 'redirect', destination: '/login' };
    }
    if (requiresTwoFactorGate(claims)) {
      return { action: 'redirect', destination: getTwoFactorGatePath(claims) };
    }
    return { action: 'redirect', destination: getRoleDefaultPath(claims.role) };
  }

  // Public login page
  if (pathname === '/login') {
    if (!claims) {
      return { action: 'allow' };
    }
    if (requiresTwoFactorGate(claims)) {
      return { action: 'redirect', destination: getTwoFactorGatePath(claims) };
    }
    return { action: 'redirect', destination: getRoleDefaultPath(claims.role) };
  }

  // TOTP 2FA onboarding & verification gate routes
  if (pathname === '/2fa/setup' || pathname === '/2fa/verify') {
    if (!claims) {
      return {
        action: 'redirect',
        destination: `/login?from=${encodeURIComponent(pathname)}`,
      };
    }

    // Already 2FA-verified full session -> go straight to portal
    if (
      claims.tfaEnabled &&
      claims.tfaVerified &&
      claims.scope !== AuthTokenScope.TFA_SETUP &&
      claims.scope !== AuthTokenScope.TFA_VERIFY
    ) {
      return { action: 'redirect', destination: getRoleDefaultPath(claims.role) };
    }

    // Enforce setup vs verify alignment for mandatory/challenged gates
    if (pathname === '/2fa/verify' && !claims.tfaEnabled) {
      return { action: 'redirect', destination: '/2fa/setup' };
    }
    if (
      pathname === '/2fa/setup' &&
      claims.tfaEnabled &&
      !claims.tfaVerified &&
      claims.scope === AuthTokenScope.TFA_VERIFY
    ) {
      return { action: 'redirect', destination: '/2fa/verify' };
    }

    return { action: 'allow' };
  }

  // Role-segregated workspace portals (/sysadmin/*, /admin/*, /teacher/*, /student/*)
  const requiredPortalRole = getRequiredPortalRole(pathname);
  if (requiredPortalRole) {
    if (!claims) {
      return {
        action: 'redirect',
        destination: `/login?from=${encodeURIComponent(pathname)}`,
      };
    }

    // Force SYSADMIN / ADMIN (and any 2FA-enabled user) through 2FA gate first
    if (requiresTwoFactorGate(claims)) {
      return { action: 'redirect', destination: getTwoFactorGatePath(claims) };
    }

    // Strict 4-Role Portal Isolation (US-004): redirect cross-role attempts to own workspace with 403 toast query
    if (claims.role !== requiredPortalRole) {
      const ownHome = getRoleDefaultPath(claims.role);
      const params = new URLSearchParams({
        forbidden: '1',
        attempted: pathname,
      });
      return {
        action: 'redirect',
        destination: `${ownHome}?${params.toString()}`,
      };
    }

    return { action: 'allow' };
  }

  return { action: 'allow' };
}
