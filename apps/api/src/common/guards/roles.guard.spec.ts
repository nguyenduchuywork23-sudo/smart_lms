import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuthTokenScope, GlobalRole } from '@smart-lms/shared';
import { RedisService } from '../services/redis.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RolesGuard } from './roles.guard';

describe('JwtAuthGuard & RolesGuard', () => {
  const secret = 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure';
  process.env.JWT_SECRET = secret;
  const jwtService = new JwtService({ secret });

  it('extracts JWT from slms_at cookie when Authorization header is absent and rejects revoked jti', async () => {
    const token = await jwtService.signAsync({
      sub: 'user-1',
      email: 'student1@lms.edu',
      role: GlobalRole.STUDENT,
      tfaEnabled: false,
      tfaVerified: false,
      sessionId: 'sess-1',
      jti: 'jti-1',
    });

    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);

    const mgetMock = jest
      .fn()
      .mockResolvedValueOnce([null, null, null])
      .mockResolvedValueOnce(['1', null, null]);

    const mockRedis = { mget: mgetMock } as unknown as RedisService;
    const guard = new JwtAuthGuard(reflector, jwtService, mockRedis);

    const reqObj: Record<string, unknown> = {
      headers: {},
      cookies: { slms_at: token },
    };

    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => reqObj,
      }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect((reqObj.user as { sub: string }).sub).toBe('user-1');

    // Second call simulates revoked jti in Redis
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('enforces Hard 2FA Gate (403 TOTP_2FA_VERIFICATION_REQUIRED) for SYSADMIN and ADMIN when tfaVerified=false', () => {
    const reflector = new Reflector();
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockImplementation((key: unknown) => {
        if (key === 'isPublic') return false;
        if (key === 'allowPre2fa') return false;
        if (key === 'roles') return [GlobalRole.SYSADMIN];
        return undefined;
      });

    const guard = new RolesGuard(reflector);

    const unverifiedCtx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          originalUrl: '/api/v1/sysadmin/settings',
          user: {
            sub: 'sys-1',
            role: GlobalRole.SYSADMIN,
            tfaEnabled: false,
            tfaVerified: false,
            scope: AuthTokenScope.TFA_SETUP,
          },
        }),
      }),
    } as unknown as ExecutionContext;

    expect(() => guard.canActivate(unverifiedCtx)).toThrow(ForbiddenException);

    // Exempt /api/v1/auth/2fa/setup even when tfaVerified=false
    const setupCtx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          originalUrl: '/api/v1/auth/2fa/setup',
          user: {
            sub: 'sys-1',
            role: GlobalRole.SYSADMIN,
            tfaEnabled: false,
            tfaVerified: false,
            scope: AuthTokenScope.TFA_SETUP,
          },
        }),
      }),
    } as unknown as ExecutionContext;

    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    expect(guard.canActivate(setupCtx)).toBe(true);
  });

  it('strictly blocks SYSADMIN from curriculum, grading, and admin academic endpoints even with tfaVerified=true', () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const guard = new RolesGuard(reflector);

    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          originalUrl: '/api/v1/sections/123/submissions/456/grade',
          user: {
            sub: 'sys-1',
            role: GlobalRole.SYSADMIN,
            tfaEnabled: true,
            tfaVerified: true,
            scope: AuthTokenScope.FULL,
          },
        }),
      }),
    } as unknown as ExecutionContext;

    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('covers JwtAuthGuard public/optional token, Bearer header, pre-auth secret, malformed payload, and missing token', async () => {
    const previousPreAuthSecret = process.env.JWT_PRE_AUTH_SECRET;
    const preAuthSecret = 'pre-auth-secret-different-from-primary-123456';
    process.env.JWT_PRE_AUTH_SECRET = preAuthSecret;
    try {
      const preAuthJwt = new JwtService({ secret: preAuthSecret });
      const mockRedis = {
        mget: jest.fn().mockResolvedValue([null, null, null]),
      } as unknown as RedisService;

      const reflector = new Reflector();
      const guard = new JwtAuthGuard(reflector, jwtService, mockRedis);

      const makeReqCtx = (reqObj: Record<string, unknown>) =>
        ({
          getHandler: () => ({}),
          getClass: () => ({}),
          switchToHttp: () => ({ getRequest: () => reqObj }),
        }) as unknown as ExecutionContext;

      // @Public() with no token -> passes
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
      const pubReq: Record<string, unknown> = { headers: {}, cookies: {} };
      await expect(guard.canActivate(makeReqCtx(pubReq))).resolves.toBe(true);
      expect(pubReq.user).toBeUndefined();

      // @Public() with invalid token -> still passes without attaching user
      const pubBadReq: Record<string, unknown> = {
        headers: { authorization: 'Bearer invalid.jwt.token' },
        cookies: {},
      };
      await expect(guard.canActivate(makeReqCtx(pubBadReq))).resolves.toBe(true);
      expect(pubBadReq.user).toBeUndefined();

      // @Public() with valid Bearer token -> attaches user
      const validToken = await jwtService.signAsync({
        sub: 'user-pub',
        email: 'p@lms.edu',
        role: GlobalRole.STUDENT,
        sessionId: 's-pub',
        jti: 'j-pub',
      });
      const pubValidReq: Record<string, unknown> = {
        headers: { authorization: `Bearer ${validToken}` },
        cookies: {},
      };
      await expect(guard.canActivate(makeReqCtx(pubValidReq))).resolves.toBe(true);
      expect((pubValidReq.user as { sub: string }).sub).toBe('user-pub');

      // Non-public missing token -> 401
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
      await expect(
        guard.canActivate(makeReqCtx({ headers: {}, cookies: {} })),
      ).rejects.toThrow(UnauthorizedException);

      // Non-public valid pre-auth secret token -> passes
      const preToken = await preAuthJwt.signAsync({
        sub: 'sys-pre',
        email: 'sys@lms.edu',
        role: GlobalRole.SYSADMIN,
        scope: AuthTokenScope.TFA_SETUP,
        sessionId: 's-pre',
        jti: 'j-pre',
      });
      const preReq: Record<string, unknown> = {
        headers: { authorization: `Bearer ${preToken}` },
        cookies: {},
      };
      await expect(guard.canActivate(makeReqCtx(preReq))).resolves.toBe(true);
      expect((preReq.user as { scope: string }).scope).toBe(AuthTokenScope.TFA_SETUP);

      // Valid signature but missing required claims -> 401
      const badClaims = await jwtService.signAsync({ sub: 'only-sub' });
      await expect(
        guard.canActivate(
          makeReqCtx({ headers: { authorization: `Bearer ${badClaims}` }, cookies: {} }),
        ),
      ).rejects.toThrow(UnauthorizedException);
    } finally {
      if (previousPreAuthSecret === undefined) {
        delete process.env.JWT_PRE_AUTH_SECRET;
      } else {
        process.env.JWT_PRE_AUTH_SECRET = previousPreAuthSecret;
      }
    }
  });

  it('covers RolesGuard @Public(), missing user (401), TFA_VERIFY scope (403), and insufficient role (403)', () => {
    const reflector = new Reflector();
    const guard = new RolesGuard(reflector);

    const makeCtx = (reqObj: Record<string, unknown>) =>
      ({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => reqObj }),
      }) as unknown as ExecutionContext;

    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) => {
      if (key === 'isPublic') return true;
      return undefined;
    });
    expect(guard.canActivate(makeCtx({}))).toBe(true);

    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) => {
      if (key === 'isPublic') return false;
      if (key === 'allowPre2fa') return false;
      if (key === 'roles') return [GlobalRole.ADMIN];
      return undefined;
    });
    expect(() => guard.canActivate(makeCtx({ originalUrl: '/api/v1/admin/users' }))).toThrow(
      UnauthorizedException,
    );

    // STUDENT with pending TFA_VERIFY scope blocked on normal route
    expect(() =>
      guard.canActivate(
        makeCtx({
          originalUrl: '/api/v1/sections',
          user: {
            sub: 's-1',
            role: GlobalRole.STUDENT,
            tfaEnabled: true,
            tfaVerified: false,
            scope: AuthTokenScope.TFA_VERIFY,
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    // STUDENT with FULL scope denied ADMIN route
    expect(() =>
      guard.canActivate(
        makeCtx({
          originalUrl: '/api/v1/admin/users',
          user: {
            sub: 's-1',
            role: GlobalRole.STUDENT,
            tfaEnabled: false,
            tfaVerified: false,
            scope: AuthTokenScope.FULL,
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    // ADMIN with verified 2FA permitted on ADMIN route
    expect(
      guard.canActivate(
        makeCtx({
          originalUrl: '/api/v1/admin/users',
          user: {
            sub: 'a-1',
            role: GlobalRole.ADMIN,
            tfaEnabled: true,
            tfaVerified: true,
            scope: AuthTokenScope.FULL,
          },
        }),
      ),
    ).toBe(true);
  });
});
