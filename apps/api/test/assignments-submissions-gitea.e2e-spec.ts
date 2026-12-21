import * as crypto from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import {
  AuthenticatedTestSession,
  createE2eTestApp,
  E2eContext,
  loginStandardUser,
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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('EPIC 6 (US-022 -> US-025): Multi-Modal Assignments, Rubrics, Direct S3 Integrity & Gitea Sandboxed Auto-Grader', () => {
  let ctx: E2eContext;
  let workerApp: INestApplication;
  let teacherSession: AuthenticatedTestSession;
  let student1Session: AuthenticatedTestSession;
  let student2Session: AuthenticatedTestSession;
  let cs301SectionId = '';

  const savedAutogradeEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const [k, v] of Object.entries({
      ENABLE_GITEA_AUTOGRADE: 'true',
      AUTOGRADE_SANDBOX_MODE: 'in-process-dev',
      ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX: 'true',
    })) {
      savedAutogradeEnv[k] = process.env[k];
      process.env[k] = v;
    }

    ctx = await createE2eTestApp();

    const { WorkerModule } = await import('../src/worker.module');
    const workerMod = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    workerApp = workerMod.createNestApplication();
    await workerApp.init();

    teacherSession = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    student1Session = await loginStandardUser(ctx.app, 'student1@lms.edu');
    student2Session = await loginStandardUser(ctx.app, 'student2@lms.edu');

    const cs301 = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    cs301SectionId = cs301.id;
  });

  afterAll(async () => {
    if (workerApp) {
      await workerApp.close();
    }
    await ctx.app.close();
    for (const [k, v] of Object.entries(savedAutogradeEnv)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  });

  it('US-022: validates Rubric criteria sum against maxScore (400 RUBRIC_POINTS_MISMATCH) and enforces 409 RUBRIC_LOCKED', async () => {
    const now = Date.now();
    const createRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Rubric Validation Lab ${now.toString().slice(-4)}`,
        instructionsMarkdown: 'Design a fault-tolerant state machine.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        weightPercent: 15,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        isPublished: true,
      })
      .expect(201);

    const assignmentId = (createRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // 1. Mismatched sum (60 + 25 = 85 !== 100) -> 400 RUBRIC_POINTS_MISMATCH
    const mismatchRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/rubric`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Mismatched Rubric',
        criteria: [
          {
            title: 'Design',
            maxPoints: 60,
            orderIndex: 0,
            levels: [{ id: 'l1', label: 'Full', points: 60 }],
          },
          {
            title: 'Clarity',
            maxPoints: 25,
            orderIndex: 1,
            levels: [{ id: 'l2', label: 'Full', points: 25 }],
          },
        ],
      })
      .expect(400);
    expect(mismatchRes.body.errorCode).toBe('RUBRIC_POINTS_MISMATCH');

    // 2. Exact match (60 + 40 = 100) -> 200 OK
    const validRubricRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/rubric`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Balanced Architecture Rubric',
        criteria: [
          {
            title: 'Correctness',
            maxPoints: 60,
            orderIndex: 0,
            levels: [
              { id: 'c1-hi', label: 'Exemplary', points: 60 },
              { id: 'c1-lo', label: 'Incomplete', points: 0 },
            ],
          },
          {
            title: 'Documentation',
            maxPoints: 40,
            orderIndex: 1,
            levels: [
              { id: 'c2-hi', label: 'Exemplary', points: 40 },
              { id: 'c2-lo', label: 'Incomplete', points: 0 },
            ],
          },
        ],
      })
      .expect(200);
    expect(validRubricRes.body.totalPoints).toBe(100);

    // 3. Lock rubric (simulating post-grading lock) -> 409 RUBRIC_LOCKED
    await ctx.prisma.rubric.update({
      where: { assignmentId },
      data: { isLocked: true },
    });

    const lockedRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/rubric`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Post-Grading Edit Attempt',
        criteria: [
          {
            title: 'Single Criterion',
            maxPoints: 100,
            orderIndex: 0,
            levels: [{ id: 'all', label: 'Full', points: 100 }],
          },
        ],
      })
      .expect(409);
    expect(lockedRes.body.errorCode).toBe('RUBRIC_LOCKED');
  });

  it('US-023: auto-saves drafts without consuming attempts, strips XSS on submit-text, enforces maxAttempts, and computes deterministic UTC latePenalty', async () => {
    const now = Date.now();
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `RichText Essay ${now.toString().slice(-4)}`,
        instructionsMarkdown: 'Analyze Paxos vs Raft.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        maxAttempts: 2,
        availableFrom: new Date(now - 72 * 3600_000).toISOString(),
        // 26 hours past due -> ceil(26 / 24) = 2 days late -> 2 * 10% = 20% penalty
        dueDate: new Date(now - 26 * 3600_000).toISOString(),
        hardCutOffDate: new Date(now + 24 * 3600_000).toISOString(),
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
        isPublished: true,
      })
      .expect(201);

    const assignmentId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // 1. Save draft twice -> latestAttemptNumber stays 0
    const draftRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/draft`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({ richTextMarkdown: '## Draft v1\nWorking notes on quorum intersection.' })
      .expect(200);
    expect(draftRes.body.latestAttemptNumber).toBe(0);

    // 2. Finalize Attempt #1 with malicious <script> payload -> sanitized + SHA-256 + 20% latePenalty
    const att1Res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/submit-text`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        richTextContent:
          '# Raft Analysis\nSafe quorum.<script>window.stealCookies()</script>',
      })
      .expect(201);

    expect(att1Res.body.attemptNumber).toBe(1);
    expect(att1Res.body.richTextContent).not.toContain('<script>');
    expect(att1Res.body.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(att1Res.body.isLate).toBe(true);
    expect(att1Res.body.latePenalty).toBe(20);

    // 3. Finalize Attempt #2 -> 201, then Attempt #3 -> 409 MAX_ATTEMPTS_REACHED
    const att2Res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/submit-text`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({ richTextContent: '# Revised Raft Analysis v2' })
      .expect(201);
    expect(att2Res.body.attemptNumber).toBe(2);

    const att3Res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/submit-text`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({ richTextContent: '# Attempt 3 over ceiling' })
      .expect(409);
    expect(att3Res.body.errorCode).toBe('MAX_ATTEMPTS_REACHED');

    // 4. Close hardCutOffDate -> Student 2 blocked with 403 SUBMISSION_HARD_CUTOFF_EXCEEDED
    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({ hardCutOffDate: new Date(now - 60_000).toISOString() })
      .expect(200);

    const cutoffRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${assignmentId}/submit-text`)
      .set('Authorization', `Bearer ${student2Session.accessToken}`)
      .send({ richTextContent: 'Past hard cutoff submission' })
      .expect(403);
    expect(cutoffRes.body.errorCode).toBe('SUBMISSION_HARD_CUTOFF_EXCEEDED');
  });

  it('US-024: performs direct-to-MinIO pre-signed PDF upload and verifies SHA-256 + magic-bytes via BullMQ submission-integrity worker', async () => {
    const now = Date.now();
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Direct S3 Architecture PDF ${now.toString().slice(-4)}`,
        instructionsMarkdown: 'Upload your system design PDF.',
        submissionMode: 'FILE_UPLOAD',
        allowedMimeTypes: ['application/pdf'],
        maxFileSizeMb: 10,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        isPublished: true,
      })
      .expect(201);

    const fileAsgnId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // 1. Disallowed executable MIME -> 400 MIME_TYPE_NOT_ALLOWED
    const badMimeRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/storage/presign-upload')
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        context: 'SUBMISSION',
        sectionId: cs301SectionId,
        targetId: fileAsgnId,
        fileName: 'exploit.exe',
        mimeType: 'application/x-msdownload',
        fileSize: 1024,
        sha256: 'a'.repeat(64),
      })
      .expect(400);
    expect(badMimeRes.body.errorCode).toBe('MIME_TYPE_NOT_ALLOWED');

    // 2. Presign genuine PDF + PUT bytes directly to MinIO (zero API proxy)
    const pdfBuffer = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
      'utf8',
    );
    const pdfSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');

    const presignRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/storage/presign-upload')
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        context: 'SUBMISSION',
        sectionId: cs301SectionId,
        targetId: fileAsgnId,
        fileName: 'consensus-report.pdf',
        mimeType: 'application/pdf',
        fileSize: pdfBuffer.byteLength,
        sha256: pdfSha256,
      })
      .expect(201);

    const presigned = presignRes.body as ApiSchemas['PresignUploadResponseDto'];
    expect(presigned.bucket).toBe('lms-submissions');

    const putRes = await fetch(presigned.uploadUrl, {
      method: 'PUT',
      headers: buildSignedPutHeaders(presigned.uploadUrl, 'application/pdf', pdfSha256),
      body: new Uint8Array(pdfBuffer),
    });
    expect(putRes.status).toBeGreaterThanOrEqual(200);
    expect(putRes.status).toBeLessThan(300);

    // 3. Commit file submission -> enqueues submission-integrity job
    const commitRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${fileAsgnId}/submit-file`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        minioKey: presigned.minioKey,
        fileName: 'consensus-report.pdf',
        mimeType: 'application/pdf',
        fileSize: pdfBuffer.byteLength,
        sha256: pdfSha256,
        mode: 'FILE_UPLOAD',
      })
      .expect(201);
    expect(commitRes.body.attemptNumber).toBe(1);

    // 4. Poll until WorkerModule's SubmissionIntegrityProcessor streams PDF & sets checksumVerified=true
    let verified = false;
    for (let i = 0; i < 20; i += 1) {
      const wsRes = await request(ctx.app.getHttpServer())
        .get(`/api/v1/sections/${cs301SectionId}/assignments/${fileAsgnId}/my-submission`)
        .set('Authorization', `Bearer ${student1Session.accessToken}`)
        .expect(200);

      const ws = wsRes.body as ApiSchemas['FullSubmissionWorkspaceDto'];
      if (ws.attempts[0]?.checksumVerified === true) {
        verified = true;
        expect(typeof ws.attempts[0].downloadUrl).toBe('string');
        break;
      }
      await sleep(300);
    }
    expect(verified).toBe(true);
  });

  it('US-025: provisions private Gitea repository from template, rejects forged HMAC webhooks (401), and runs sandboxed BullMQ auto-grader to PASSED', async () => {
    const now = Date.now();
    const giteaAsgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Gitea Lab ${now.toString().slice(-5)}`,
        instructionsMarkdown: 'Implement sum(a, b) in index.js.',
        submissionMode: 'GITEA_REPO',
        maxScore: 100,
        maxAttempts: 5,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        giteaTemplateOwner: 'lms-templates',
        giteaTemplateRepo: 'cs301-starter',
        autogradeConfigJson: {
          testCommand: ['node', 'test.js'],
          timeoutSec: 30,
          teacherTestFiles: [
            {
              path: 'test.js',
              content: [
                'const assert = require("node:assert/strict");',
                'const { sum } = require("./index");',
                'assert.equal(sum(7, 8), 15);',
                'assert.equal(sum(-3, 10), 7);',
                'console.log("SANDBOX_AUTOGRADE_SUITE_PASSED");',
              ].join('\n'),
            },
          ],
        },
        isPublished: true,
      })
      .expect(201);

    const giteaAsgnId = (giteaAsgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // 1. Provision student's private Gitea repository & verify idempotency
    const prov1 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${giteaAsgnId}/gitea/provision`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({})
      .expect(201);

    const provBody = prov1.body as ApiSchemas['ProvisionGiteaWorkspaceResponseDto'];
    expect(provBody.repoOwner).toBeTruthy();
    expect(provBody.repoName).toBeTruthy();
    expect(provBody.cloneUrl).toContain(provBody.repoName);

    const prov2 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${cs301SectionId}/assignments/${giteaAsgnId}/gitea/provision`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({});
    expect([200, 201]).toContain(prov2.status);
    expect(prov2.body.repoName).toBe(provBody.repoName);

    // 2. Push/update index.js in the provisioned live Gitea repository and capture real commit SHA
    const giteaBaseUrl = (process.env.GITEA_PUBLIC_URL ?? 'http://localhost:3002').replace(
      /\/$/,
      '',
    );
    const giteaToken = (process.env.GITEA_ADMIN_TOKEN ?? '').trim();
    const isPlaceholderToken =
      !giteaToken ||
      /^(replace[-_]|pending[-_]bootstrap|changeme|placeholder|<)/i.test(giteaToken);
    const giteaAdminUser = process.env.GITEA_ADMIN_USERNAME?.trim() || 'lms-gitea-admin';
    const giteaAdminPass =
      process.env.GITEA_ADMIN_PASSWORD?.trim() || 'SmartLmsGiteaAdmin2026!';
    const giteaAuthorization = !isPlaceholderToken
      ? `token ${giteaToken}`
      : `Basic ${Buffer.from(`${giteaAdminUser}:${giteaAdminPass}`, 'utf8').toString('base64')}`;

    const authHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: giteaAuthorization,
    };

    const existingFileRes = await fetch(
      `${giteaBaseUrl}/api/v1/repos/${provBody.repoOwner}/${provBody.repoName}/contents/index.js`,
      { headers: authHeaders },
    );
    const existingFileJson = (await existingFileRes.json()) as { sha?: string };

    const solutionSource = 'function sum(a, b) { return a + b; }\nmodule.exports = { sum };\n';
    const commitFileRes = await fetch(
      `${giteaBaseUrl}/api/v1/repos/${provBody.repoOwner}/${provBody.repoName}/contents/index.js`,
      {
        method: existingFileJson.sha ? 'PUT' : 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          message: 'Implement verified sum(a, b) for autograder',
          content: Buffer.from(solutionSource, 'utf8').toString('base64'),
          branch: 'main',
          ...(existingFileJson.sha ? { sha: existingFileJson.sha } : {}),
        }),
      },
    );
    expect(commitFileRes.ok).toBe(true);
    const commitData = (await commitFileRes.json()) as { commit?: { sha?: string } };
    const headCommitSha = commitData.commit?.sha ?? '';
    expect(headCommitSha).toMatch(/^[a-f0-9]{40}$/);

    // 3. Reject forged X-Gitea-Signature with 401 Unauthorized
    const webhookPayload = JSON.stringify({
      ref: 'refs/heads/main',
      after: headCommitSha,
      repository: {
        name: provBody.repoName,
        full_name: `${provBody.repoOwner}/${provBody.repoName}`,
        owner: {
          login: provBody.repoOwner,
          username: provBody.repoOwner,
        },
      },
    });

    await request(ctx.app.getHttpServer())
      .post('/api/v1/webhooks/gitea')
      .set('Content-Type', 'application/json')
      .set('X-Gitea-Event', 'push')
      .set('X-Gitea-Signature', '00deadbeef00deadbeef00deadbeef00deadbeef00deadbeef00deadbeef0000')
      .send(webhookPayload)
      .expect(401);

    // 4. Deliver valid HMAC-SHA256 signed push webhook -> 202 Accepted -> BullMQ GiteaAutogradeProcessor
    const subRow = await ctx.prisma.submission.findUniqueOrThrow({
      where: { id: provBody.submissionId },
    });
    const secret = subRow.giteaWebhookSecret ?? process.env.GITEA_WEBHOOK_SECRET ?? '';
    const validHmac = crypto
      .createHmac('sha256', secret)
      .update(Buffer.from(webhookPayload, 'utf8'))
      .digest('hex');

    const acceptedRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/webhooks/gitea')
      .set('Content-Type', 'application/json')
      .set('X-Gitea-Event', 'push')
      .set('X-Gitea-Signature', validHmac)
      .send(webhookPayload)
      .expect(202);

    expect(acceptedRes.body.submissionId).toBe(provBody.submissionId);

    // 5. Poll until sandboxed BullMQ GiteaAutogradeProcessor clones commit, overlays test.js & scores 100 PASSED
    let gradedWorkspace: ApiSchemas['FullSubmissionWorkspaceDto'] | null = null;
    for (let i = 0; i < 40; i += 1) {
      const wsRes = await request(ctx.app.getHttpServer())
        .get(`/api/v1/sections/${cs301SectionId}/assignments/${giteaAsgnId}/my-submission`)
        .set('Authorization', `Bearer ${student1Session.accessToken}`)
        .expect(200);

      const ws = wsRes.body as ApiSchemas['FullSubmissionWorkspaceDto'];
      const latest = ws.attempts[0];
      if (latest && (latest.autogradeStatus === 'PASSED' || latest.autogradeStatus === 'FAILED' || latest.autogradeStatus === 'SYSTEM_ERROR')) {
        gradedWorkspace = ws;
        break;
      }
      await sleep(400);
    }

    expect(gradedWorkspace).not.toBeNull();
    const gradedAttempt = gradedWorkspace!.attempts[0]!;
    expect(gradedAttempt.autogradeStatus).toBe('PASSED');
    expect(Number(gradedAttempt.autogradeScore)).toBe(100);
    expect(Number(gradedWorkspace!.finalScore)).toBe(100);
    expect(gradedWorkspace!.gradeRecord?.finalScore).toBe(100);
    expect(JSON.stringify(gradedAttempt.autogradeLogJson)).toContain(
      'SANDBOX_AUTOGRADE_SUITE_PASSED',
    );
  }, 45_000);
});
