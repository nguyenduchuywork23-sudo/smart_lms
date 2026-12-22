import * as crypto from 'crypto';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { SettingCategory as PrismaSettingCategory } from '@prisma/client';
import { AcademicWorkflowType, AuthTokenScope, GlobalRole, SettingCategory } from '@smart-lms/shared';
import {
  AuditService,
  AuthenticatedUser,
  constantTimeEqualHex,
  decryptSettingSecretPayload,
  encryptSettingSecretPayload,
  isEncryptedSettingEnvelope,
  RedisService,
  resolveSettingsEncryptionKey,
} from '../../common';
import { PrismaService } from '../../prisma';
import { QueuesProducerService } from '../../queues';
import { AcademicWorkflowsProcessor } from '../../queues/processors/academic-workflows.processor';
import { GiteaApiService } from '../gitea/gitea-api.service';
import { StorageService } from '../storage/storage.service';
import { SysAdminSettingsService } from './sysadmin-settings.service';
import { SysAdminService } from './sysadmin.service';

describe('US-010 (gitea.adminToken AES-256-GCM) & US-011 (Async Worker Backup) Hardening', () => {
  const sysAdminActor: AuthenticatedUser = {
    id: '11111111-1111-4111-8111-111111111111',
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'sysadmin@lms.edu',
    role: GlobalRole.SYSADMIN,
    tfaEnabled: true,
    tfaVerified: true,
    jti: 'jti-sys',
    sessionId: 'sess-sys',
    scope: AuthTokenScope.FULL,
  };
  const meta = { ipAddress: '127.0.0.1', userAgent: 'Jest' };

  describe('US-010 — Encrypted gitea.adminToken with legacy compatibility and zero cleartext leak', () => {
    it('encrypts gitea.adminToken in PostgreSQL, masks API response & AuditLog, and decrypts both encrypted & legacy rows in GiteaApiService', async () => {
      const persistedState: { row: Record<string, unknown> | null } = { row: null };
      const auditRecords: Array<Record<string, unknown>> = [];

      const mockPrisma = {
        systemSetting: {
          findUnique: jest.fn().mockImplementation(async () => persistedState.row),
          upsert: jest.fn().mockImplementation(async ({ create }: { create: Record<string, unknown> }) => {
            persistedState.row = {
              ...create,
              updatedAt: new Date('2026-12-22T00:00:00.000Z'),
            };
            return persistedState.row;
          }),
        },
        $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) => cb(mockPrisma)),
      } as unknown as PrismaService;

      const mockRedis = { set: jest.fn() } as unknown as RedisService;
      const mockAudit = {
        record: jest.fn(async (entry: Record<string, unknown>) => {
          auditRecords.push(entry);
        }),
      } as unknown as AuditService;

      const settingsService = new SysAdminSettingsService(mockPrisma, mockRedis, mockAudit);
      const rawToken = 'gitea_real_prod_token_998877665544';

      const serialized = await settingsService.updateSetting(
        'gitea.adminToken',
        {
          valueJson: { token: rawToken },
          category: SettingCategory.GITEA,
          isSecret: true,
        },
        sysAdminActor,
        meta,
      );

      // 1. Persisted DB value MUST be AES-256-GCM envelope and NEVER contain cleartext
      expect(isEncryptedSettingEnvelope(persistedState.row?.valueJson)).toBe(true);
      expect(JSON.stringify(persistedState.row?.valueJson)).not.toContain(rawToken);

      // 2. API response and AuditLog MUST be masked ("********5544")
      expect(serialized.valueJson).toEqual({ token: '********5544' });
      expect(JSON.stringify(auditRecords)).not.toContain(rawToken);

      // 3. GiteaApiService reads & decrypts the encrypted DB token transparently
      const savedEnvToken = process.env.GITEA_ADMIN_TOKEN;
      process.env.GITEA_ADMIN_TOKEN = 'replace-after-gitea-init-bootstrap';
      try {
        const giteaService = new GiteaApiService(mockPrisma);
        const resolvedEncrypted = await giteaService.resolveAdminToken();
        expect(resolvedEncrypted).toBe(rawToken);

        // 4. Backward compatibility: legacy plaintext object & string rows still resolve cleanly
        persistedState.row = {
          key: 'gitea.adminToken',
          category: PrismaSettingCategory.GITEA,
          isSecret: true,
          valueJson: { token: 'legacy_plain_token_abcd1234' },
        };
        expect(await giteaService.resolveAdminToken()).toBe('legacy_plain_token_abcd1234');

        persistedState.row = {
          key: 'gitea.adminToken',
          category: PrismaSettingCategory.GITEA,
          isSecret: true,
          valueJson: 'legacy_raw_string_token_9876',
        };
        expect(await giteaService.resolveAdminToken()).toBe('legacy_raw_string_token_9876');
      } finally {
        if (savedEnvToken === undefined) {
          delete process.env.GITEA_ADMIN_TOKEN;
        } else {
          process.env.GITEA_ADMIN_TOKEN = savedEnvToken;
        }
      }

      // Also exercise crypto helpers directly for coverage + fail-closed production key guard
      const env = encryptSettingSecretPayload({ token: 'abc12345' });
      expect(decryptSettingSecretPayload(env)).toEqual({ token: 'abc12345' });
      expect(decryptSettingSecretPayload(null)).toBeNull();
      expect(constantTimeEqualHex('aabb', 'aabb')).toBe(true);
      expect(constantTimeEqualHex('aabb', 'aabc')).toBe(false);
      expect(constantTimeEqualHex('', '')).toBe(false);

      // Fail-closed production AES key check (rejects missing, short, or dev default keys)
      expect(() =>
        resolveSettingsEncryptionKey({ NODE_ENV: 'production' }),
      ).toThrow(/SETTINGS_ENCRYPTION_KEY_MISSING_IN_PRODUCTION/);
      expect(() =>
        resolveSettingsEncryptionKey({
          NODE_ENV: 'production',
          SETTINGS_ENCRYPTION_KEY: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        }),
      ).toThrow(/SETTINGS_ENCRYPTION_KEY_MISSING_IN_PRODUCTION/);
      expect(() =>
        resolveSettingsEncryptionKey({
          NODE_ENV: 'production',
          SETTINGS_ENCRYPTION_KEY: 'too-short-key',
        }),
      ).toThrow(/SETTINGS_ENCRYPTION_KEY_MISSING_IN_PRODUCTION/);
      const prodKey = crypto.randomBytes(32).toString('hex');
      expect(
        resolveSettingsEncryptionKey({
          NODE_ENV: 'production',
          SETTINGS_ENCRYPTION_KEY: prodKey,
        }),
      ).toBe(prodKey);
      // Rollback safety: encrypted DB envelope has no cleartext `.token` field so pre-PR#16 code
      // safely falls back to GITEA_ADMIN_TOKEN env / bootstrap file without crashing or leaking
      expect((env as unknown as Record<string, unknown>).token).toBeUndefined();
    });
  });

  describe('US-011 — Async Metadata Backup on academic-workflows Worker', () => {
    it('enqueues backup snapshot onto academic-workflows with jobId/status, inspects status, and handles queue failures cleanly', async () => {
      const enqueueMock = jest.fn().mockResolvedValue({ id: 'backup-snapshot-test' });
      const getJobMock = jest.fn();
      const mockProducer = {
        enqueueAcademicWorkflow: enqueueMock,
        getQueue: jest.fn().mockReturnValue({ getJob: getJobMock }),
      } as unknown as QueuesProducerService;

      const mockPrisma = {} as unknown as PrismaService;
      const mockRedis = {} as unknown as RedisService;
      const mockAudit = { record: jest.fn().mockResolvedValue({}) } as unknown as AuditService;
      const mockSettings = {} as unknown as SysAdminSettingsService;

      const sysAdminService = new SysAdminService(
        mockPrisma,
        mockRedis,
        mockAudit,
        mockSettings,
        mockProducer,
      );

      try {
        const res = await sysAdminService.triggerMetadataBackup(sysAdminActor, meta);
        expect(res.triggered).toBe(true);
        expect(res.queueName).toBe('academic-workflows');
        expect(res.status).toBe('QUEUED');
        expect(res.jobId).toBe('backup-snapshot-test');
        expect(enqueueMock).toHaveBeenCalledWith(
          expect.objectContaining({
            workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
            backupId: res.backupId,
            requestedByUserId: sysAdminActor.sub,
            targetBucket: res.bucket,
            targetObjectKey: res.objectKey,
          }),
          expect.objectContaining({ jobId: `backup-snapshot-${res.backupId}` }),
        );

        // Status polling: COMPLETED (must verify workflowType === SYSTEM_BACKUP_SNAPSHOT)
        getJobMock.mockResolvedValueOnce({
          id: res.jobId,
          attemptsMade: 1,
          data: { workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT },
          getState: jest.fn().mockResolvedValue('completed'),
          returnvalue: {
            artifactKey: `${res.bucket}/${res.objectKey}`,
            sizeBytes: 1024,
          },
          failedReason: null,
          finishedOn: 1766400000000,
        });
        const completedStatus = await sysAdminService.getBackupJobStatus(res.jobId);
        expect(completedStatus).toMatchObject({
          jobId: res.jobId,
          status: 'COMPLETED',
          artifactKey: `${res.bucket}/${res.objectKey}`,
          sizeBytes: 1024,
          failedReason: null,
        });

        // Status polling: FAILED
        getJobMock.mockResolvedValueOnce({
          id: 'job-failed',
          attemptsMade: 3,
          data: { workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT },
          getState: jest.fn().mockResolvedValue('failed'),
          returnvalue: null,
          failedReason: 'MinIO unreachable',
          finishedOn: 1766400000000,
        });
        const failedStatus = await sysAdminService.getBackupJobStatus('job-failed');
        expect(failedStatus.status).toBe('FAILED');
        expect(failedStatus.failedReason).toBe('MinIO unreachable');

        // Status polling: non-backup workflow job in same queue MUST return 404
        getJobMock.mockResolvedValueOnce({
          id: 'at-risk-job-1',
          attemptsMade: 1,
          data: { workflowType: AcademicWorkflowType.AT_RISK_SCAN },
          getState: jest.fn().mockResolvedValue('completed'),
        });
        await expect(sysAdminService.getBackupJobStatus('at-risk-job-1')).rejects.toThrow(
          NotFoundException,
        );

        // Status polling: missing job -> 404
        getJobMock.mockResolvedValueOnce(null);
        await expect(sysAdminService.getBackupJobStatus('missing-job')).rejects.toThrow(
          NotFoundException,
        );

        // Verify worker backup artifact includes userCounts & catalog and redacts all secret settings
        let capturedArtifact: Record<string, unknown> | undefined;
        const workerPrisma = {
          systemSetting: {
            findMany: jest.fn().mockResolvedValue([
              {
                key: 'gitea.adminToken',
                category: PrismaSettingCategory.GITEA,
                isSecret: true,
                description: 'Gitea token',
                updatedAt: new Date('2026-12-22T00:00:00Z'),
                valueJson: encryptSettingSecretPayload({ token: 'SUPER_SECRET_SHOULD_NEVER_EXPORT' }),
              },
              {
                key: 'storage.maxUploadSizeMb',
                category: PrismaSettingCategory.STORAGE,
                isSecret: false,
                description: 'Limit',
                updatedAt: new Date('2026-12-22T00:00:00Z'),
                valueJson: { maxMb: 100 },
              },
            ]),
          },
          academicTerm: { findMany: jest.fn().mockResolvedValue([{ code: '2026-FALL' }]) },
          department: { findMany: jest.fn().mockResolvedValue([{ code: 'CS' }]) },
          course: { findMany: jest.fn().mockResolvedValue([{ code: 'CS301' }]) },
          courseSection: { findMany: jest.fn().mockResolvedValue([{ sectionCode: 'CS301-01' }]) },
          user: {
            groupBy: jest.fn().mockResolvedValue([
              { role: 'STUDENT', _count: { _all: 12 } },
              { role: 'TEACHER', _count: { _all: 2 } },
            ]),
          },
          auditLog: { create: jest.fn().mockResolvedValue({}) },
        } as unknown as PrismaService;
        const workerStorage = {
          putJsonSnapshot: jest.fn(async (bucket: string, key: string, payload: Record<string, unknown>) => {
            capturedArtifact = payload;
            return { bucket, key, byteLength: Buffer.byteLength(JSON.stringify(payload)) };
          }),
        } as unknown as StorageService;
        const workerProc = new AcademicWorkflowsProcessor(workerPrisma, workerStorage);
        await workerProc.process({
          name: 'workflow:system_backup_snapshot',
          attemptsMade: 0,
          data: {
            workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
            backupId: res.backupId,
            requestedByUserId: sysAdminActor.sub,
            targetBucket: res.bucket,
            targetObjectKey: res.objectKey,
            triggeredAtIso: res.createdAt,
          },
        } as never);

        expect(capturedArtifact).toMatchObject({
          backupId: res.backupId,
          userCounts: [
            { role: 'STUDENT', count: 12 },
            { role: 'TEACHER', count: 2 },
          ],
          counts: { settings: 2, terms: 1, departments: 1, courses: 1, sections: 1 },
        });
        expect(JSON.stringify(capturedArtifact)).not.toContain('SUPER_SECRET_SHOULD_NEVER_EXPORT');
        expect(JSON.stringify(capturedArtifact)).not.toContain('__aes256gcm');
        expect((capturedArtifact?.settings as Array<{ valueJson: unknown }>)[0]?.valueJson).toBe(
          '[REDACTED_SECRET]',
        );

        // Enqueue error -> 503 ServiceUnavailableException + audit failure log
        enqueueMock.mockRejectedValueOnce(new Error('Redis DB 1 connection lost'));
        await expect(sysAdminService.triggerMetadataBackup(sysAdminActor, meta)).rejects.toThrow(
          ServiceUnavailableException,
        );
        expect(mockAudit.record).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'SYSADMIN_BACKUP_SNAPSHOT_ENQUEUE_FAILED' }),
        );
      } finally {
        sysAdminService.onModuleDestroy();
      }
    });
  });
});
