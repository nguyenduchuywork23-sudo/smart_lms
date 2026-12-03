import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { GlobalRole } from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { AuditLogInterceptor } from './audit-log.interceptor';
import { AuditService, scrubSensitiveValue } from '../services/audit.service';

describe('AuditService & AuditLogInterceptor', () => {
  it('scrubs passwordHash, encryptedSecret, tokens, and recovery codes while keeping benign fields', () => {
    const input = {
      maxMb: 100,
      email: 'admin@lms.edu',
      passwordHash: '$2a$10$secret',
      encryptedSecret: 'deadbeef',
      authTag: '112233',
      iv: 'aabbcc',
      nested: {
        accessToken: 'jwt-secret-value',
        refreshToken: 'rt-secret-value',
        recoveryCodesHash: ['h1', 'h2'],
        allowed: 'visible-value',
      },
    };

    const scrubbed = scrubSensitiveValue(input) as Record<string, unknown>;

    expect(scrubbed.maxMb).toBe(100);
    expect(scrubbed.email).toBe('admin@lms.edu');
    expect(scrubbed.passwordHash).toBe('[REDACTED]');
    expect(scrubbed.encryptedSecret).toBe('[REDACTED]');
    expect(scrubbed.authTag).toBe('[REDACTED]');
    expect(scrubbed.iv).toBe('[REDACTED]');

    const nested = scrubbed.nested as Record<string, unknown>;
    expect(nested.accessToken).toBe('[REDACTED]');
    expect(nested.refreshToken).toBe('[REDACTED]');
    expect(nested.recoveryCodesHash).toBe('[REDACTED]');
    expect(nested.allowed).toBe('visible-value');
  });

  it('persists scrubbed immutable AuditLog via AuditService', async () => {
    const createMock = jest.fn().mockResolvedValue({
      id: 'audit-1',
      createdAt: new Date('2026-12-02T09:00:00.000Z'),
    });
    const mockPrisma = {
      auditLog: { create: createMock },
    } as unknown as PrismaService;

    const service = new AuditService(mockPrisma);

    await service.record({
      actorId: '00000000-0000-4000-8000-000000000001',
      actorRole: GlobalRole.SYSADMIN,
      action: 'SYSADMIN_SETTING_UPDATED',
      targetEntity: 'SystemSetting',
      targetId: 'smtp.password',
      beforeJson: { password: 'oldPassword123' },
      afterJson: { password: 'newPassword456', port: 587 },
      ipAddress: '127.0.0.1',
      userAgent: 'Jest',
    });

    expect(createMock).toHaveBeenCalledTimes(1);
    const callData = createMock.mock.calls[0][0].data as Record<string, unknown>;
    expect(callData.beforeJson).toEqual({ password: '[REDACTED]' });
    expect(callData.afterJson).toEqual({ password: '[REDACTED]', port: 587 });
  });

  it('intercepts decorated controller routes and writes audit metadata', async () => {
    const recordMock = jest.fn().mockResolvedValue({ id: 'audit-2', createdAt: new Date() });
    const mockAuditService = { record: recordMock } as unknown as AuditService;
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue({
      action: 'GRADE_UPDATED',
      targetEntity: 'Submission',
      targetIdParam: 'submissionId',
    });

    const interceptor = new AuditLogInterceptor(reflector, mockAuditService);

    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          user: {
            sub: 'teacher-uuid',
            role: GlobalRole.TEACHER,
          },
          params: { submissionId: 'sub-123' },
          body: { rawScore: 95, apiSecret: 'top-secret' },
          headers: { 'user-agent': 'Supertest' },
          ip: '10.0.0.5',
        }),
      }),
    } as unknown as ExecutionContext;

    const next: CallHandler = {
      handle: () => of({ id: 'grade-1', finalScore: 95 }),
    };

    const result = await lastValueFrom(interceptor.intercept(ctx, next));
    expect(result).toEqual({ id: 'grade-1', finalScore: 95 });
    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'teacher-uuid',
        actorRole: GlobalRole.TEACHER,
        action: 'GRADE_UPDATED',
        targetEntity: 'Submission',
        targetId: 'sub-123',
        ipAddress: '10.0.0.5',
      }),
    );
  });
});
