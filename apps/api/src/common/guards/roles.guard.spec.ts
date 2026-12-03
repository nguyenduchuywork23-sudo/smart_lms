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
});
