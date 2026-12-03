import * as crypto from 'crypto';
import request from 'supertest';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import {
  AuthenticatedTestSession,
  createE2eTestApp,
  E2eContext,
  loginPrivilegedWith2fa,
  loginStandardUser,
  SEEDED_PASSWORD,
} from './e2e-test.helper';

function buildSignedPutHeaders(
  uploadUrl: string,
  mimeType: string,
  sha256Hex: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
  };
  const parsed = new URL(uploadUrl);
  const signedRaw =
    parsed.searchParams.get('X-Amz-SignedHeaders') ??
    parsed.searchParams.get('x-amz-signedheaders') ??
    '';
  const signedSet = new Set(
    signedRaw
      .split(';')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  if (signedSet.has('x-amz-checksum-sha256')) {
    headers['x-amz-checksum-sha256'] = Buffer.from(sha256Hex, 'hex').toString('base64');
  }
  if (signedSet.has('x-amz-meta-sha256-hex')) {
    headers['x-amz-meta-sha256-hex'] = sha256Hex.toLowerCase();
  }
  return headers;
}

describe('EPIC 8 (US-031 -> US-032): Remote Exam Integrity Proctoring Telemetry, S3 Webcam Evidence & RBAC Isolation', () => {
  let ctx: E2eContext;
  let adminSession: AuthenticatedTestSession;
  let assignedTeacherSession: AuthenticatedTestSession;
  let unassignedTeacherSession: AuthenticatedTestSession;
  let student1Session: AuthenticatedTestSession;

  let proctoredSectionId = '';
  let snapshotMinioKey = '';

  beforeAll(async () => {
    ctx = await createE2eTestApp();
    adminSession = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    assignedTeacherSession = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    student1Session = await loginStandardUser(ctx.app, 'student1@lms.edu');

    // Provision a second Teacher NOT assigned to proctoredSectionId via CSV import
    const suffix = Date.now().toString().slice(-5);
    const otherTeacherEmail = `other.teacher.${suffix}@lms.edu`;
    await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/users/import-csv')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        csvContent: `email,fullName,institutionalCode,role\n${otherTeacherEmail},Dr Unassigned,TCH-U${suffix},TEACHER`,
        atomic: true,
        dryRun: false,
        defaultPassword: SEEDED_PASSWORD,
      })
      .expect(200);

    unassignedTeacherSession = await loginStandardUser(ctx.app, otherTeacherEmail);

    const seededSection = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });

    const secRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/sections')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        courseId: seededSection.courseId,
        termId: seededSection.termId,
        sectionCode: `CS301-PRC-${suffix}`,
        capacity: 30,
        status: 'IN_PROGRESS',
      })
      .expect(201);
    proctoredSectionId = (secRes.body as { id: string }).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${proctoredSectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [
          { userId: assignedTeacherSession.user.id, sectionRole: 'TEACHER' },
          { userId: student1Session.user.id, sectionRole: 'STUDENT' },
        ],
        overrideCapacity: false,
      })
      .expect(201);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('US-031: escalates RiskSeverity LOW -> MEDIUM -> HIGH -> CRITICAL, uploads JPEG snapshot to lms-proctoring, and blocks STUDENT presign-download with 403', async () => {
    const sessionToken = `sess-proctor-${Date.now()}`;

    // 1st tab switch -> LOW
    const ev1 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${proctoredSectionId}/integrity/events`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        sessionToken,
        eventType: 'TAB_BLUR',
        tabSwitchCount: 1,
      })
      .expect(201);
    expect(ev1.body.severity).toBe('LOW');

    // 2nd switch -> MEDIUM
    const ev2 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${proctoredSectionId}/integrity/events`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        sessionToken,
        eventType: 'VISIBILITY_HIDDEN',
        tabSwitchCount: 2,
      })
      .expect(201);
    expect(ev2.body.severity).toBe('MEDIUM');

    // 3rd switch -> HIGH
    const ev3 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${proctoredSectionId}/integrity/events`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        sessionToken,
        eventType: 'TAB_BLUR',
        tabSwitchCount: 3,
      })
      .expect(201);
    expect(ev3.body.severity).toBe('HIGH');

    // Presign & upload JPEG webcam frame directly to lms-proctoring
    const jpegBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
    ]);
    const jpegSha = crypto.createHash('sha256').update(jpegBytes).digest('hex');

    const presignRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/storage/presign-upload')
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        context: 'PROCTORING_SNAPSHOT',
        sectionId: proctoredSectionId,
        fileName: 'webcam-frame-01.jpg',
        mimeType: 'image/jpeg',
        fileSize: jpegBytes.byteLength,
        sha256: jpegSha,
      })
      .expect(201);

    expect(presignRes.body.bucket).toBe('lms-proctoring');
    snapshotMinioKey = presignRes.body.minioKey as string;

    const putRes = await fetch(presignRes.body.uploadUrl as string, {
      method: 'PUT',
      headers: buildSignedPutHeaders(
        presignRes.body.uploadUrl as string,
        'image/jpeg',
        jpegSha,
      ),
      body: new Uint8Array(jpegBytes),
    });
    expect(putRes.ok).toBe(true);

    // 5th switch + webcam snapshot -> CRITICAL
    const evCrit = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${proctoredSectionId}/integrity/events`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        sessionToken,
        eventType: 'WEBCAM_SNAPSHOT',
        tabSwitchCount: 5,
        snapshotMinioKey,
        snapshotSha256: jpegSha,
      })
      .expect(201);
    expect(evCrit.body.severity).toBe('CRITICAL');

    // STUDENT cannot download lms-proctoring objects directly -> 403
    const stuDownloadAttempt = await request(ctx.app.getHttpServer())
      .get(
        `/api/v1/storage/presign-download?bucket=lms-proctoring&objectKey=${encodeURIComponent(snapshotMinioKey)}`,
      )
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(403);
    expect(stuDownloadAttempt.body.errorCode).toBe('PROCTORING_EVIDENCE_RESTRICTED');
  });

  it('US-032: blocks STUDENT & unassigned TEACHER with 403 on integrity/reports while allowing assigned TEACHER & 2FA ADMIN with valid 300s S3 snapshot URLs', async () => {
    // 1. STUDENT blocked with 403
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${proctoredSectionId}/integrity/reports`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(403);

    // 2. Unassigned TEACHER blocked with 403 by CourseContextGuard
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${proctoredSectionId}/integrity/reports`)
      .set('Authorization', `Bearer ${unassignedTeacherSession.accessToken}`)
      .expect(403);

    // 3. Assigned section TEACHER receives ranked CRITICAL report + live pre-signed snapshot URL
    const tchReportRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${proctoredSectionId}/integrity/reports?severity=CRITICAL`)
      .set('Authorization', `Bearer ${assignedTeacherSession.accessToken}`)
      .expect(200);

    const report = tchReportRes.body as ApiSchemas['IntegritySectionReportsResponseDto'];
    expect(report.totalSessions).toBeGreaterThanOrEqual(1);
    expect(report.highOrCriticalCount).toBeGreaterThanOrEqual(1);

    const sess = report.sessions[0]!;
    expect(sess.peakSeverity).toBe('CRITICAL');
    expect(sess.maxTabSwitchCount).toBeGreaterThanOrEqual(5);
    expect(sess.snapshotCount).toBeGreaterThanOrEqual(1);

    const snapEv = sess.events.find((e) => Boolean(e.snapshotDownloadUrl));
    expect(snapEv).toBeDefined();

    const snapFetch = await fetch(snapEv!.snapshotDownloadUrl as string);
    expect(snapFetch.status).toBe(200);

    // 4. 2FA-verified global ADMIN permitted via allowAdminRead: true
    const adminReportRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${proctoredSectionId}/integrity/reports`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .expect(200);
    expect(adminReportRes.body.totalSessions).toBeGreaterThanOrEqual(1);
  });
});
