import { ExecutionContext, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GlobalRole } from '@smart-lms/shared';
import { RedisService } from '../services/redis.service';
import { MaintenanceGuard } from './maintenance.guard';

describe('MaintenanceGuard', () => {
  function buildContext(options: {
    isPublic?: boolean;
    url?: string;
    role?: GlobalRole;
  }): { ctx: ExecutionContext; reflector: Reflector } {
    const reflector = new Reflector();
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue(Boolean(options.isPublic));

    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          originalUrl: options.url ?? '/api/v1/sections',
          url: options.url ?? '/api/v1/sections',
          user: options.role
            ? { sub: 'u1', role: options.role }
            : undefined,
        }),
      }),
    } as unknown as ExecutionContext;

    return { ctx, reflector };
  }

  it('blocks STUDENT, TEACHER, and ADMIN with 503 SYSTEM_UNDER_MAINTENANCE when Redis flag is 1', async () => {
    const mockRedis = {
      get: jest.fn().mockResolvedValue('1'),
    } as unknown as RedisService;

    for (const role of [GlobalRole.STUDENT, GlobalRole.TEACHER, GlobalRole.ADMIN]) {
      const { ctx, reflector } = buildContext({ role, url: '/api/v1/sections' });
      const guard = new MaintenanceGuard(reflector, mockRedis);
      await expect(guard.canActivate(ctx)).rejects.toThrow(ServiceUnavailableException);
    }
  });

  it('allows SYSADMIN recovery access even when maintenance flag is 1', async () => {
    const mockRedis = {
      get: jest.fn().mockResolvedValue('1'),
    } as unknown as RedisService;

    const { ctx, reflector } = buildContext({
      role: GlobalRole.SYSADMIN,
      url: '/api/v1/sysadmin/maintenance',
    });
    const guard = new MaintenanceGuard(reflector, mockRedis);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('exempts @Public(), /api/v1/health, and /api/v1/auth/login during maintenance', async () => {
    const mockRedis = {
      get: jest.fn().mockResolvedValue('1'),
    } as unknown as RedisService;

    const publicCase = buildContext({ isPublic: true, url: '/api/v1/system/public-status' });
    await expect(new MaintenanceGuard(publicCase.reflector, mockRedis).canActivate(publicCase.ctx)).resolves.toBe(true);

    const healthCase = buildContext({ isPublic: false, url: '/api/v1/health' });
    await expect(new MaintenanceGuard(healthCase.reflector, mockRedis).canActivate(healthCase.ctx)).resolves.toBe(true);

    const loginCase = buildContext({ isPublic: false, url: '/api/v1/auth/login' });
    await expect(new MaintenanceGuard(loginCase.reflector, mockRedis).canActivate(loginCase.ctx)).resolves.toBe(true);
  });

  it('allows normal requests when maintenance flag is unset or 0', async () => {
    const mockRedis = {
      get: jest.fn().mockResolvedValue(null),
    } as unknown as RedisService;

    const normalCase = buildContext({ role: GlobalRole.STUDENT, url: '/api/v1/sections' });
    await expect(
      new MaintenanceGuard(normalCase.reflector, mockRedis).canActivate(normalCase.ctx),
    ).resolves.toBe(true);
  });
});
