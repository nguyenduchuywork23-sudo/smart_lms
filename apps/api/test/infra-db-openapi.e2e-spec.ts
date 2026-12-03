import * as crypto from 'crypto';
import request from 'supertest';
import { GlobalRole, SubmissionMode } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import {
  createE2eTestApp,
  type E2eContext,
  loginStandardUser,
} from './e2e-test.helper';

describe('EPIC 1 — Infra Health, PostgreSQL Immutability Triggers & OpenAPI Contract (US-001..US-004)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eTestApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  describe('US-001 — Live Readiness Probe & Public Status', () => {
    it('GET /api/v1/health verifies live PostgreSQL 16, Redis 7, MinIO (4 buckets), and Gitea', async () => {
      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/health')
        .expect(200);

      const body = res.body as ApiSchemas['HealthCheckResponseDto'];
      expect(body.status).toBe('ok');
      expect(body.details.database.status).toBe('up');
      expect(body.details.redis.status).toBe('up');
      expect(body.details.minio.status).toBe('up');
      expect(body.details.minio.bucketCount).toBeGreaterThanOrEqual(4);
      expect(body.details.gitea.status).toBe('up');
    });

    it('GET /api/v1/system/public-status exposes maintenance & SSO state without leaking secrets', async () => {
      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/system/public-status')
        .expect(200);

      const body = res.body as ApiSchemas['PublicSystemStatusResponseDto'];
      expect(['operational', 'maintenance']).toContain(body.status);
      expect(body.enabledProviders).toEqual(
        expect.arrayContaining(['google', 'gitea', 'oidc']),
      );
      expect(JSON.stringify(body)).not.toContain('SmartLmsPgSecret');
      expect(JSON.stringify(body)).not.toContain('7aca1389495f26b29e996665145e2118576bc49e');
    });
  });

  describe('US-002 — PostgreSQL SQLSTATE 55000 Immutability Triggers', () => {
    it('aborts UPDATE and DELETE on AuditLog with SQLSTATE 55000', async () => {
      const auditRow = await ctx.prisma.auditLog.create({
        data: {
          actorRole: GlobalRole.SYSADMIN,
          action: 'E2E_IMMUTABILITY_TEST',
          targetEntity: 'AuditLog',
          targetId: 'immutability-probe',
          afterJson: { verified: true },
        },
      });

      await expect(
        ctx.prisma.auditLog.update({
          where: { id: auditRow.id },
          data: { action: 'TAMPERED_ACTION' },
        }),
      ).rejects.toThrow(/55000|immutable/i);

      await expect(
        ctx.prisma.auditLog.delete({
          where: { id: auditRow.id },
        }),
      ).rejects.toThrow(/55000|immutable/i);
    });

    it('aborts immutable column tampering & DELETE on SubmissionAttempt with SQLSTATE 55000 while permitting worker checksumVerified updates', async () => {
      const student = await ctx.prisma.user.findUniqueOrThrow({
        where: { email: 'student1@lms.edu' },
      });
      const section = await ctx.prisma.courseSection.findFirstOrThrow({
        where: { sectionCode: 'CS301-01' },
      });

      const assignment = await ctx.prisma.assignment.create({
        data: {
          sectionId: section.id,
          title: `Immutability Test Assignment ${crypto.randomUUID().slice(0, 6)}`,
          instructionsMarkdown: 'Verify append-only attempt trigger.',
          submissionMode: SubmissionMode.FILE_UPLOAD,
          availableFrom: new Date(Date.now() - 86400_000),
          dueDate: new Date(Date.now() + 86400_000),
          hardCutOffDate: new Date(Date.now() + 172800_000),
          allowedMimeTypes: ['application/pdf'],
          isPublished: true,
        },
      });

      const submission = await ctx.prisma.submission.create({
        data: {
          assignmentId: assignment.id,
          studentId: student.id,
          latestAttemptNumber: 1,
        },
      });

      const originalSha = 'a'.repeat(64);
      const attempt = await ctx.prisma.submissionAttempt.create({
        data: {
          submissionId: submission.id,
          attemptNumber: 1,
          mode: SubmissionMode.FILE_UPLOAD,
          minioKey: `submissions/${submission.id}/1/report.pdf`,
          fileName: 'report.pdf',
          mimeType: 'application/pdf',
          fileSize: 2048,
          sha256: originalSha,
        },
      });

      // Tampering with sha256 MUST fail with SQLSTATE 55000
      await expect(
        ctx.prisma.submissionAttempt.update({
          where: { id: attempt.id },
          data: { sha256: 'b'.repeat(64) },
        }),
      ).rejects.toThrow(/55000|immutable/i);

      // Deleting SubmissionAttempt MUST fail with SQLSTATE 55000
      await expect(
        ctx.prisma.submissionAttempt.delete({
          where: { id: attempt.id },
        }),
      ).rejects.toThrow(/55000|immutable/i);

      // Async BullMQ worker updating checksumVerified MUST succeed
      const verifiedAttempt = await ctx.prisma.submissionAttempt.update({
        where: { id: attempt.id },
        data: { checksumVerified: true },
      });
      expect(verifiedAttempt.checksumVerified).toBe(true);
      expect(verifiedAttempt.sha256).toBe(originalSha);
    });
  });

  describe('US-003 & US-004 — OpenAPI 3.0 Spec Compliance, ValidationPipe & /auth/me', () => {
    it('serves OpenAPI 3.0 spec at /api/docs-json with bearerAuth security on protected routes', async () => {
      const res = await request(ctx.app.getHttpServer())
        .get('/api/docs-json')
        .expect(200);

      const doc = res.body as {
        openapi: string;
        paths: Record<string, Record<string, { security?: Array<Record<string, string[]>> }>>;
        components?: { schemas?: Record<string, unknown> };
      };

      expect(doc.openapi).toMatch(/^3\.0\./);
      expect(Object.keys(doc.paths).length).toBeGreaterThanOrEqual(35);
      expect(Object.keys(doc.components?.schemas ?? {}).length).toBeGreaterThanOrEqual(60);

      const publicOperations = new Set([
        'GET /api/v1/health',
        'GET /api/v1/system/public-status',
        'POST /api/v1/auth/login',
        'POST /api/v1/auth/refresh',
        'GET /api/v1/auth/oauth/{provider}',
        'GET /api/v1/auth/oauth/{provider}/callback',
        'POST /api/v1/webhooks/gitea',
      ]);

      for (const [routePath, methods] of Object.entries(doc.paths)) {
        for (const [httpMethod, operation] of Object.entries(methods)) {
          const opKey = `${httpMethod.toUpperCase()} ${routePath}`;
          if (publicOperations.has(opKey)) continue;
          const secList = operation.security ?? [];
          const hasBearer = secList.some((entry) => 'access-token' in entry);
          expect(hasBearer).toBe(true);
        }
      }
    });

    it('rejects unknown JSON properties via ValidationPipe (forbidNonWhitelisted: true)', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: 'student1@lms.edu',
          password: 'SmartLms@2026!',
          injectedAdminFlag: true,
        })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(res.body).toHaveProperty('errorCode');
      expect(res.body).toHaveProperty('timestamp');
    });

    it('GET /api/v1/auth/me returns exact role and totpEnabled flags (US-004)', async () => {
      const studentSession = await loginStandardUser(ctx.app, 'student1@lms.edu');
      const meRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${studentSession.accessToken}`)
        .expect(200);

      const me = meRes.body as ApiSchemas['AuthUserProfileDto'];
      expect(me.email).toBe('student1@lms.edu');
      expect(me.role).toBe(GlobalRole.STUDENT);
      expect(typeof me.totpEnabled).toBe('boolean');
      expect(me.institutionalCode).toBe('STU-2026001');
    });
  });
});
