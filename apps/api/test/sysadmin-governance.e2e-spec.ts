import * as crypto from 'crypto';
import { Worker } from 'bullmq';
import request from 'supertest';
import { GlobalRole, StorageUploadContext } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { QueueMonitorService } from '../src/modules/sysadmin/queue-monitor.service';
import {
  type AuthenticatedTestSession,
  createE2eTestApp,
  type E2eContext,
  loginPrivilegedWith2fa,
  loginStandardUser,
  resetUserTotpToUnenrolled,
} from './e2e-test.helper';

describe('EPIC 3 — SysAdmin Settings, BullMQ Recovery, Immutable Audit Explorer & Maintenance Lockout (US-010..US-013)', () => {
  let ctx: E2eContext;
  let sysAdmin: AuthenticatedTestSession;
  let admin: AuthenticatedTestSession;
  let teacher: AuthenticatedTestSession;
  let student: AuthenticatedTestSession;

  beforeAll(async () => {
    ctx = await createE2eTestApp();
    sysAdmin = await loginPrivilegedWith2fa(ctx, 'sysadmin@lms.edu');
    admin = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    teacher = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    student = await loginStandardUser(ctx.app, 'student1@lms.edu');
  });

  afterAll(async () => {
    // Guarantee maintenance mode is OFF before exiting
    await ctx.redis.set('sys:maintenance', '0');
    await resetUserTotpToUnenrolled(ctx.prisma, 'sysadmin@lms.edu');
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
    await ctx.app.close();
  });

  describe('US-010 — Dynamic Runtime SystemSetting with Secret Masking & Live Enforcement', () => {
    it('masks secret settings ("********...") and enforces updated storage.maxUploadSizeMb ceiling immediately with AuditLog', async () => {
      // Non-SysAdmin roles receive 403
      await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/settings')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .expect(403);
      await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/settings')
        .set('Authorization', `Bearer ${teacher.accessToken}`)
        .expect(403);

      const listRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/settings')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(200);

      const settings = listRes.body as ApiSchemas['SystemSettingItemDto'][];
      const secretSettings = settings.filter((s) => s.isSecret);
      expect(secretSettings.length).toBeGreaterThanOrEqual(1);
      for (const sec of secretSettings) {
        expect(JSON.stringify(sec.valueJson)).toContain('********');
        expect(JSON.stringify(sec.valueJson)).not.toContain('7aca1389495f26b29e996665145e2118576bc49e');
      }

      // Set ceiling to 50 MB first, then raise to 100 MB and verify AuditLog before/after
      await request(ctx.app.getHttpServer())
        .put('/api/v1/sysadmin/settings/storage.maxUploadSizeMb')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .send({ valueJson: { maxMb: 50 } })
        .expect(200);

      const updateRes = await request(ctx.app.getHttpServer())
        .put('/api/v1/sysadmin/settings/storage.maxUploadSizeMb')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .send({ valueJson: { maxMb: 100 } })
        .expect(200);

      expect(updateRes.body.valueJson).toEqual({ maxMb: 100 });

      const section = await ctx.prisma.courseSection.findFirstOrThrow({
        where: { sectionCode: 'CS301-01' },
      });

      // 75 MB upload presign succeeds under new 100 MB ceiling without API restart!
      await request(ctx.app.getHttpServer())
        .post('/api/v1/storage/presign-upload')
        .set('Authorization', `Bearer ${student.accessToken}`)
        .send({
          context: StorageUploadContext.SUBMISSION,
          sectionId: section.id,
          fileName: 'large-archive.pdf',
          mimeType: 'application/pdf',
          fileSize: 75 * 1024 * 1024,
          sha256: 'c'.repeat(64),
        })
        .expect(201);

      const auditEntry = await ctx.prisma.auditLog.findFirst({
        where: {
          action: 'SYSADMIN_SETTING_UPDATED',
          targetId: 'storage.maxUploadSizeMb',
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(auditEntry?.beforeJson).toEqual({ maxMb: 50 });
      expect(auditEntry?.afterJson).toEqual({ maxMb: 100 });
    });
  });

  describe('US-011 — Infrastructure Overview, 5-Queue Telemetry, Failed-Job Retry & Snapshot Backup', () => {
    it('reports healthy PostgreSQL, Redis, MinIO (4 buckets), and Gitea + triggers MinIO metadata backup', async () => {
      const infraRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/infrastructure/overview')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(200);

      const overview = infraRes.body as ApiSchemas['InfrastructureOverviewResponseDto'];
      expect(overview.status).toBe('healthy');
      expect(overview.postgres.healthy).toBe(true);
      expect(overview.redis.healthy).toBe(true);
      expect(overview.minio.healthy).toBe(true);
      expect(overview.minio.buckets.map((b) => b.name)).toEqual(
        expect.arrayContaining([
          'lms-curriculum',
          'lms-submissions',
          'lms-tickets',
          'lms-proctoring',
        ]),
      );
      expect(overview.gitea.healthy).toBe(true);

      const backupRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/sysadmin/backups/trigger')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .send({})
        .expect(200);

      const backup = backupRes.body as ApiSchemas['BackupTriggerResponseDto'];
      expect(backup.triggered).toBe(true);
      expect(backup.queueName).toBe('academic-workflows');
      expect(backup.status).toBe('QUEUED');
      expect(backup.jobId).toContain('backup-snapshot-');

      const statusRes = await request(ctx.app.getHttpServer())
        .get(`/api/v1/sysadmin/backups/${encodeURIComponent(backup.jobId)}`)
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(200);
      expect(statusRes.body.jobId).toBe(backup.jobId);
      expect(['QUEUED', 'ACTIVE', 'COMPLETED']).toContain(statusRes.body.status);

      // Unknown backup job ID returns 404
      await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/backups/non-existent-backup-job')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(404);

      // Unrelated academic-workflows job ID (non-SYSTEM_BACKUP_SNAPSHOT) MUST also return 404
      const queueMonitor = ctx.app.get(QueueMonitorService);
      const academicQueue = queueMonitor.getQueueInstance('academic-workflows');
      const nonBackupJobId = `non-backup-${crypto.randomUUID().slice(0, 8)}`;
      const nonBackupJob = await academicQueue.add(
        'AT_RISK_SCAN',
        { workflowType: 'AT_RISK_SCAN', triggeredAtIso: new Date().toISOString() },
        { jobId: nonBackupJobId, delay: 60_000 },
      );
      try {
        await request(ctx.app.getHttpServer())
          .get(`/api/v1/sysadmin/backups/${encodeURIComponent(nonBackupJobId)}`)
          .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
          .expect(404);
      } finally {
        await nonBackupJob.remove().catch(() => undefined);
      }

      // Non-SYSADMIN (ADMIN) receives 403 on backup status endpoint
      await request(ctx.app.getHttpServer())
        .get(`/api/v1/sysadmin/backups/${encodeURIComponent(backup.jobId)}`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .expect(403);
    });

    it('lists all 5 BullMQ queues, retries a synthetic failed job, and logs SYSADMIN_QUEUE_JOB_RETRY', async () => {
      const queueMonitor = ctx.app.get(QueueMonitorService);
      const queue = queueMonitor.getQueueInstance('gitea-autograde');
      const syntheticJobId = `e2e-fail-${crypto.randomUUID().slice(0, 8)}`;

      const redisHost = process.env.REDIS_HOST ?? 'localhost';
      const redisPort = Number.parseInt(process.env.REDIS_PORT ?? '6379', 10);
      const redisPassword = process.env.REDIS_PASSWORD || undefined;
      const redisQueueDb = Number.parseInt(process.env.REDIS_QUEUE_DB ?? '1', 10);

      const failingWorker = new Worker(
        'gitea-autograde',
        async (job) => {
          if (job.id === syntheticJobId) {
            throw new Error('Synthetic E2E sandbox timeout');
          }
          return { ok: true };
        },
        {
          prefix: process.env.BULLMQ_PREFIX ?? 'bull',
          connection: {
            host: redisHost,
            port: redisPort,
            password: redisPassword,
            db: redisQueueDb,
            maxRetriesPerRequest: null,
          },
        },
      );

      await failingWorker.waitUntilReady();

      const failedDetected = new Promise<void>((resolve) => {
        failingWorker.on('failed', (job) => {
          if (job?.id === syntheticJobId) {
            resolve();
          }
        });
      });

      const addedJob = await queue.add(
        'synthetic-e2e-autograde',
        { syntheticProbe: true, failOnFirstAttempt: true, testProbe: true },
        { jobId: syntheticJobId, attempts: 1, removeOnFail: false },
      );

      await Promise.race([
        failedDetected,
        new Promise<void>((resolve) => setTimeout(resolve, 4000)),
      ]);
      await failingWorker.close();

      if ((await addedJob.getState()) !== 'failed') {
        await addedJob.moveToFailed(
          new Error('Synthetic E2E sandbox timeout'),
          `lock-${syntheticJobId}`,
          false,
        );
      }

      try {
        const queuesRes = await request(ctx.app.getHttpServer())
          .get('/api/v1/sysadmin/queues')
          .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
          .expect(200);

        const queueList = queuesRes.body as ApiSchemas['BullQueueStatsItemDto'][];
        expect(queueList).toHaveLength(5);
        const autogradeStats = queueList.find((q) => q.queueName === 'gitea-autograde');
        expect(autogradeStats?.failed).toBeGreaterThanOrEqual(1);
        expect(autogradeStats?.failedJobs.some((fj) => fj.id === syntheticJobId)).toBe(true);

        // Retry failed job via SysAdmin API
        const retryRes = await request(ctx.app.getHttpServer())
          .post(`/api/v1/sysadmin/queues/gitea-autograde/jobs/${syntheticJobId}/retry`)
          .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
          .send({})
          .expect(200);
        expect(retryRes.body.retried).toBe(true);

        const stateAfterRetry = await addedJob.getState();
        expect(stateAfterRetry).not.toBe('failed');

        const retryLog = await ctx.prisma.auditLog.findFirst({
          where: {
            action: 'SYSADMIN_QUEUE_JOB_RETRY',
            targetId: `gitea-autograde:${syntheticJobId}`,
          },
        });
        expect(retryLog).not.toBeNull();
      } finally {
        await addedJob.remove().catch(() => undefined);
      }
    });
  });

  describe('US-012 & US-013 — AuditLog Forensics Export & Emergency Maintenance Mode Lockout', () => {
    it('filters AuditLog records and exports both CSV and JSON compliance streams', async () => {
      const logsRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/audit-logs?actorRole=SYSADMIN&action=SYSADMIN_SETTING_UPDATED&limit=10')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(200);

      const page = logsRes.body as ApiSchemas['PaginatedAuditLogsResponseDto'];
      expect(page.total).toBeGreaterThanOrEqual(1);
      expect(page.items[0]?.action).toBe('SYSADMIN_SETTING_UPDATED');

      const csvRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/audit-logs/export?format=csv&actorRole=SYSADMIN')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.text).toContain('SYSADMIN_SETTING_UPDATED');

      const jsonRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/audit-logs/export?format=json&actorRole=SYSADMIN')
        .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
        .expect(200);
      expect(jsonRes.headers['content-type']).toContain('application/json');
    });

    it('enforces 503 SYSTEM_UNDER_MAINTENANCE for STUDENT/ADMIN while preserving SYSADMIN & /health, then restores 200', async () => {
      const freshStudent = await loginStandardUser(ctx.app, 'student1@lms.edu');
      const freshAdmin = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
      try {
        await request(ctx.app.getHttpServer())
          .post('/api/v1/sysadmin/maintenance')
          .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
          .send({
            enabled: true,
            reason: 'Emergency PostgreSQL security patch',
          })
          .expect(200);

        // STUDENT and ADMIN blocked with 503
        const studentBlocked = await request(ctx.app.getHttpServer())
          .get('/api/v1/sections')
          .set('Authorization', `Bearer ${freshStudent.accessToken}`)
          .expect(503);
        expect(studentBlocked.body.errorCode).toBe('SYSTEM_UNDER_MAINTENANCE');

        await request(ctx.app.getHttpServer())
          .get('/api/v1/admin/terms')
          .set('Authorization', `Bearer ${freshAdmin.accessToken}`)
          .expect(503);

        // SYSADMIN & /health remain operational (200)
        await request(ctx.app.getHttpServer()).get('/api/v1/health').expect(200);
        await request(ctx.app.getHttpServer())
          .get('/api/v1/sysadmin/settings')
          .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
          .expect(200);
      } finally {
        await request(ctx.app.getHttpServer())
          .post('/api/v1/sysadmin/maintenance')
          .set('Authorization', `Bearer ${sysAdmin.accessToken}`)
          .send({ enabled: false })
          .expect(200);
      }

      // STUDENT immediately resumes 200 OK
      await request(ctx.app.getHttpServer())
        .get('/api/v1/sections')
        .set('Authorization', `Bearer ${freshStudent.accessToken}`)
        .expect(200);
    });
  });
});
