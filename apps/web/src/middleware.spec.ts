import { SignJWT } from 'jose';
import { NextRequest } from 'next/server';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_REFRESH_COOKIE_NAME,
  AuthTokenScope,
  GlobalRole,
  type JwtAccessPayload,
} from '@smart-lms/shared';
import {
  evaluateRouteAccess,
  getRoleDefaultPath,
  verifyEdgeAccessToken,
} from './lib/auth-edge';
import { middleware } from './middleware';

const TEST_SECRET = 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure';

async function mintTestJwt(
  overrides: Partial<JwtAccessPayload>,
  expiresIn = '15m',
  secret = TEST_SECRET,
): Promise<string> {
  const payload: JwtAccessPayload = {
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'user@lms.edu',
    role: GlobalRole.STUDENT,
    tfaEnabled: false,
    tfaVerified: false,
    sessionId: '22222222-2222-4222-8222-222222222222',
    jti: '33333333-3333-4333-8333-333333333333',
    scope: AuthTokenScope.FULL,
    ...overrides,
  };

  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

describe('Next.js 14 Edge Middleware & 4-Role Isolation Matrix (US-004)', () => {
  beforeEach(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  describe('evaluateRouteAccess — Unauthenticated', () => {
    it.each([
      ['/sysadmin', '/login?from=%2Fsysadmin'],
      ['/sysadmin/settings', '/login?from=%2Fsysadmin%2Fsettings'],
      ['/admin/catalog', '/login?from=%2Fadmin%2Fcatalog'],
      ['/teacher/sections', '/login?from=%2Fteacher%2Fsections'],
      ['/student/dashboard', '/login?from=%2Fstudent%2Fdashboard'],
      ['/2fa/setup', '/login?from=%2F2fa%2Fsetup'],
      ['/2fa/verify', '/login?from=%2F2fa%2Fverify'],
      ['/', '/login'],
    ])('redirects unauthenticated request %s -> %s', (path, expectedDest) => {
      const decision = evaluateRouteAccess(path, null);
      expect(decision).toEqual({ action: 'redirect', destination: expectedDest });
    });

    it.each(['/login', '/oauth/callback', '/maintenance', '/api/health'])(
      'allows public route %s without session token',
      (publicPath) => {
        expect(evaluateRouteAccess(publicPath, null)).toEqual({ action: 'allow' });
      },
    );
  });

  describe('evaluateRouteAccess — Mandatory TOTP 2FA Gate for SYSADMIN & ADMIN (US-004, US-007)', () => {
    it('forces SYSADMIN with tfaEnabled=false & tfaVerified=false to /2fa/setup', () => {
      const claims: JwtAccessPayload = {
        sub: 'sys-1',
        email: 'sysadmin@lms.edu',
        role: GlobalRole.SYSADMIN,
        tfaEnabled: false,
        tfaVerified: false,
        sessionId: 'sess-1',
        jti: 'jti-1',
        scope: AuthTokenScope.TFA_SETUP,
      };
      expect(evaluateRouteAccess('/sysadmin', claims)).toEqual({
        action: 'redirect',
        destination: '/2fa/setup',
      });
      expect(evaluateRouteAccess('/sysadmin/settings', claims)).toEqual({
        action: 'redirect',
        destination: '/2fa/setup',
      });
      expect(evaluateRouteAccess('/2fa/setup', claims)).toEqual({ action: 'allow' });
      expect(evaluateRouteAccess('/2fa/verify', claims)).toEqual({
        action: 'redirect',
        destination: '/2fa/setup',
      });
    });

    it('forces ADMIN with tfaEnabled=true & tfaVerified=false to /2fa/verify', () => {
      const claims: JwtAccessPayload = {
        sub: 'adm-1',
        email: 'admin@lms.edu',
        role: GlobalRole.ADMIN,
        tfaEnabled: true,
        tfaVerified: false,
        sessionId: 'sess-2',
        jti: 'jti-2',
        scope: AuthTokenScope.TFA_VERIFY,
      };
      expect(evaluateRouteAccess('/admin/catalog', claims)).toEqual({
        action: 'redirect',
        destination: '/2fa/verify',
      });
      expect(evaluateRouteAccess('/2fa/verify', claims)).toEqual({ action: 'allow' });
    });

    it('allows STUDENT with tfaEnabled=false onto /student/* and optional /2fa/setup', () => {
      const claims: JwtAccessPayload = {
        sub: 'stu-1',
        email: 'student1@lms.edu',
        role: GlobalRole.STUDENT,
        tfaEnabled: false,
        tfaVerified: false,
        sessionId: 'sess-3',
        jti: 'jti-3',
        scope: AuthTokenScope.FULL,
      };
      expect(evaluateRouteAccess('/student/dashboard', claims)).toEqual({ action: 'allow' });
      expect(evaluateRouteAccess('/2fa/setup', claims)).toEqual({ action: 'allow' });
    });
  });

  describe('evaluateRouteAccess — Cross-Role Portal Segregation Matrix (All 4 Roles)', () => {
    const verifiedRoleClaims = (role: GlobalRole): JwtAccessPayload => ({
      sub: `uid-${role}`,
      email: `${role.toLowerCase()}@lms.edu`,
      role,
      tfaEnabled: role === GlobalRole.SYSADMIN || role === GlobalRole.ADMIN,
      tfaVerified: role === GlobalRole.SYSADMIN || role === GlobalRole.ADMIN,
      sessionId: `sess-${role}`,
      jti: `jti-${role}`,
      scope: AuthTokenScope.FULL,
    });

    it.each<[GlobalRole, string]>([
      [GlobalRole.SYSADMIN, '/sysadmin/settings'],
      [GlobalRole.ADMIN, '/admin/users'],
      [GlobalRole.TEACHER, '/teacher/sections'],
      [GlobalRole.STUDENT, '/student/dashboard'],
    ])('permits %s to access own portal route %s', (role, ownPath) => {
      expect(evaluateRouteAccess(ownPath, verifiedRoleClaims(role))).toEqual({
        action: 'allow',
      });
    });

    it.each<[GlobalRole, string]>([
      [GlobalRole.STUDENT, '/sysadmin/settings'],
      [GlobalRole.STUDENT, '/admin/catalog'],
      [GlobalRole.STUDENT, '/teacher/sections'],
      [GlobalRole.TEACHER, '/sysadmin/queues'],
      [GlobalRole.TEACHER, '/admin/users'],
      [GlobalRole.TEACHER, '/student/dashboard'],
      [GlobalRole.ADMIN, '/sysadmin/audit-logs'],
      [GlobalRole.ADMIN, '/teacher'],
      [GlobalRole.ADMIN, '/student/dashboard'],
      [GlobalRole.SYSADMIN, '/admin/catalog'],
      [GlobalRole.SYSADMIN, '/teacher/sections'],
      [GlobalRole.SYSADMIN, '/student/dashboard'],
    ])('blocks %s from cross-role route %s and redirects with forbidden=1', (role, targetPath) => {
      const decision = evaluateRouteAccess(targetPath, verifiedRoleClaims(role));
      const expectedHome = getRoleDefaultPath(role);
      expect(decision).toEqual({
        action: 'redirect',
        destination: `${expectedHome}?forbidden=1&attempted=${encodeURIComponent(targetPath)}`,
      });
    });
  });

  describe('verifyEdgeAccessToken & middleware() integration', () => {
    it('verifies valid HS256 JWT and rejects tampered signatures', async () => {
      const validJwt = await mintTestJwt({
        role: GlobalRole.TEACHER,
        email: 'teacher@lms.edu',
      });
      const verified = await verifyEdgeAccessToken(validJwt, TEST_SECRET);
      expect(verified?.role).toBe(GlobalRole.TEACHER);
      expect(verified?.email).toBe('teacher@lms.edu');

      const tampered = await verifyEdgeAccessToken(`${validJwt}tampered`, TEST_SECRET);
      expect(tampered).toBeNull();
    });

    it('redirects authenticated STUDENT hitting /sysadmin/settings to /student/dashboard?forbidden=1', async () => {
      const studentJwt = await mintTestJwt({
        role: GlobalRole.STUDENT,
        email: 'student1@lms.edu',
      });

      const req = new NextRequest('http://localhost:3000/sysadmin/settings', {
        headers: {
          cookie: `${AUTH_ACCESS_COOKIE_NAME}=${studentJwt}`,
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(307);
      const location = res.headers.get('location') ?? '';
      expect(location).toContain('/student/dashboard?forbidden=1');
    });

    it('rotates expired/missing slms_at using slms_rt cookie via /auth/refresh', async () => {
      const rotatedJwt = await mintTestJwt({
        role: GlobalRole.STUDENT,
        email: 'student1@lms.edu',
      });

      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          accessToken: rotatedJwt,
          challenge: 'NONE',
        }),
        headers: {
          getSetCookie: () => [
            `${AUTH_ACCESS_COOKIE_NAME}=${rotatedJwt}; Path=/; HttpOnly`,
          ],
        },
      } as unknown as Response);

      try {
        const req = new NextRequest('http://localhost:3000/student/dashboard', {
          headers: {
            cookie: `${AUTH_REFRESH_COOKIE_NAME}=sess-1.secret-hex`,
          },
        });

        const res = await middleware(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('set-cookie')).toContain(AUTH_ACCESS_COOKIE_NAME);
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('clears stale slms_at cookie and renders /login when ?sessionExpired=1 is set after remote revocation', async () => {
      const revokedButSignedJwt = await mintTestJwt({
        role: GlobalRole.STUDENT,
        email: 'student1@lms.edu',
      });

      const req = new NextRequest('http://localhost:3000/login?sessionExpired=1', {
        headers: {
          cookie: `${AUTH_ACCESS_COOKIE_NAME}=${revokedButSignedJwt}`,
        },
      });

      const res = await middleware(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('set-cookie')).toContain(`${AUTH_ACCESS_COOKIE_NAME}=;`);
    });
  });
});
