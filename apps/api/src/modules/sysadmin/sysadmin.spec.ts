import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, SettingCategory as PrismaSettingCategory } from '@prisma/client';
import { AuthTokenScope, GlobalRole, SettingCategory } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { QueueMonitorService } from './queue-monitor.service';
import { SysAdminSettingsService } from './sysadmin-settings.service';

describe('SysAdminSettingsService & QueueMonitorService', () => {
  const sysAdminActor: AuthenticatedUser = {
    id: 'sys-1',
    sub: 'sys-1',
    email: 'sysadmin@lms.edu',
    role: GlobalRole.SYSADMIN,
    tfaEnabled: true,
    tfaVerified: true,
    sessionId: 's1',
    jti: 'j1',
    scope: AuthTokenScope.FULL,
  };

  it('masks secret SystemSetting values as "********abcd" and encrypts/decrypts secret payloads', () => {
    const service = new SysAdminSettingsService(
      {} as PrismaService,
      {} as RedisService,
      {} as AuditService,
    );

    const envelope = service.encryptSecretPayload({ password: 'SmtpPassword9876' });
    expect(JSON.stringify(envelope)).not.toContain('SmtpPassword9876');

    const serialized = service.serializeSetting({
      key: 'smtp.password',
      category: PrismaSettingCategory.SMTP,
      valueJson: envelope as unknown as Prisma.JsonObject,
      isSecret: true,
      description: 'SMTP secret',
      updatedById: sysAdminActor.sub,
      updatedAt: new Date('2026-12-02T09:00:00.000Z'),
    });

    expect(serialized.valueJson).toEqual({ password: '********9876' });

    // Validate category payload schema check
    expect(() =>
      service.validateValueForCategory(SettingCategory.STORAGE, { maxMb: -10 }),
    ).toThrow(BadRequestException);
  });

  it('rejects unknown BullMQ queue names with 404 and retries failed jobs with AuditLog', async () => {
    const auditRecord = jest.fn().mockResolvedValue({ id: 'a1' });
    const monitor = new QueueMonitorService({ record: auditRecord } as unknown as AuditService);

    await expect(
      monitor.retryFailedJob('unknown-queue-name', '1', sysAdminActor, {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
      }),
    ).rejects.toThrow(NotFoundException);

    const retryMock = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(monitor, 'getQueueInstance').mockReturnValue({
      getJob: jest.fn().mockResolvedValue({
        id: '42',
        name: 'autograde',
        retry: retryMock,
      }),
      close: jest.fn().mockResolvedValue(undefined),
    } as never);

    const res = await monitor.retryFailedJob('gitea-autograde', '42', sysAdminActor, {
      ipAddress: '127.0.0.1',
      userAgent: 'Jest',
    });

    expect(res).toEqual({ retried: true, queueName: 'gitea-autograde', jobId: '42' });
    expect(retryMock).toHaveBeenCalledTimes(1);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SYSADMIN_QUEUE_JOB_RETRY',
        targetId: 'gitea-autograde:42',
      }),
    );
  });
});
