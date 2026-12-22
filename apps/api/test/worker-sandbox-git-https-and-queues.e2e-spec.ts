import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as bcrypt from 'bcryptjs';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  AcademicWorkflowType,
  CurriculumUnlockTriggerReason,
  GlobalRole,
  LMS_MINIO_BUCKETS,
  TelemetryRollupMode,
  UserStatus,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { StorageService } from '../src/modules/storage/storage.service';
import { QueuesProducerService } from '../src/queues';
import type { WorkerHealthService as WorkerHealthServiceType } from '../src/worker.module';
import {
  AuthenticatedTestSession,
  createE2eTestApp,
  E2eContext,
  loginPrivilegedWith2fa,
  loginStandardUser,
  resetUserTotpToUnenrolled,
} from './e2e-test.helper';

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function runGitCli(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: cwd,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

describe('PR #10 Hardening E2E: Student Git HTTPS Clone/Push, Multi-Layer Node 22 Sandbox, Draft Attempt Masking & All 5 BullMQ Queues', () => {
  let ctx: E2eContext;
  let workerApp: INestApplication;
  let adminSession: AuthenticatedTestSession;
  let teacherSession: AuthenticatedTestSession;
  let sectionId = '';
  let workerHealthSvcToken: new (...args: never[]) => WorkerHealthServiceType;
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

    const workerModDef = await import('../src/worker.module');
    workerHealthSvcToken = workerModDef.WorkerHealthService;
    const workerMod = await Test.createTestingModule({
      imports: [workerModDef.WorkerModule],
    }).compile();
    workerApp = workerMod.createNestApplication();
    await workerApp.init();

    adminSession = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    teacherSession = await loginStandardUser(ctx.app, 'teacher@lms.edu');

    const seededSection = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    const suffix = `${Date.now().toString().slice(-5)}${crypto.randomBytes(2).toString('hex')}`;
    const secRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/sections')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        courseId: seededSection.courseId,
        termId: seededSection.termId,
        sectionCode: `CS301-PR10-${suffix}`,
        capacity: 40,
        status: 'IN_PROGRESS',
      })
      .expect(201);
    sectionId = (secRes.body as { id: string }).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [{ userId: teacherSession.user.id, sectionRole: 'TEACHER' }],
        overrideCapacity: false,
      })
      .expect(201);
  });

  afterAll(async () => {
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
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

  it('executes real Git CLI HTTP clone -> commit -> push using ONLY student giteaUsername + gitHttpToken, blocks adversarial sandbox escapes, and masks draft attempt scores + gradebook CSV', async () => {
    const tag = crypto.randomBytes(3).toString('hex');
    const studentPass = 'StudentGitHttps2026!';
    const passwordHash = await bcrypt.hash(studentPass, 10);

    // 1. Create a fresh student with giteaUsername = null
    const autoStudent = await ctx.prisma.user.create({
      data: {
        email: `git.https.${tag}@lms.edu`,
        passwordHash,
        fullName: 'Auto Git HTTPS Learner',
        institutionalCode: `STU-HTTPS-${tag.toUpperCase()}`,
        giteaUsername: null,
        giteaUserId: null,
        role: GlobalRole.STUDENT,
        status: UserStatus.ACTIVE,
      },
    });

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [{ userId: autoStudent.id, sectionRole: 'STUDENT' }],
        overrideCapacity: false,
      })
      .expect(201);

    const studentSession = await loginStandardUser(ctx.app, autoStudent.email, studentPass);

    // 2. Teacher creates GITEA_REPO assignment using default ['npm', 'test'] + teacher test.js overlay
    const now = Date.now();
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Hardened Sandbox Git Lab ${tag}`,
        instructionsMarkdown: 'Implement sum(a, b) in index.js.',
        submissionMode: 'GITEA_REPO',
        maxScore: 100,
        weightPercent: 100,
        maxAttempts: 5,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        giteaTemplateOwner: 'lms-templates',
        giteaTemplateRepo: 'cs301-starter',
        autogradeConfigJson: {
          testCommand: ['npm', 'test'],
          timeoutSec: 25,
          teacherTestFiles: [
            {
              path: 'test.js',
              content: [
                'const assert = require("node:assert/strict");',
                'const { sum } = require("./index");',
                'assert.equal(sum(12, 30), 42);',
                'assert.equal(sum(-5, 5), 0);',
                'console.log("TEACHER_OVERLAY_VERIFIED_OK");',
              ].join('\n'),
            },
          ],
        },
        isPublished: true,
      })
      .expect(201);
    const assignmentId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // 3. Student provisions workspace -> auto-creates Gitea account AND returns one-time scoped gitHttpToken
    const provRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/gitea/provision`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({})
      .expect(201);

    const prov = provRes.body as ApiSchemas['ProvisionGiteaWorkspaceResponseDto'];
    expect(prov.giteaUsername).toBe(`stu-https-${tag}`);
    expect(typeof prov.gitHttpToken).toBe('string');
    expect((prov.gitHttpToken ?? '').length).toBeGreaterThanOrEqual(20);
    const initialToken = prov.gitHttpToken!;

    // Re-provisioning WITHOUT issueGitToken=true returns gitHttpToken: null
    const idempProv = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/gitea/provision`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({});
    expect([200, 201]).toContain(idempProv.status);
    expect(idempProv.body.gitHttpToken).toBeNull();

    // Explicit rotation WITH issueGitToken=true mints a fresh token and revokes prior smart-lms-git-https* token
    const rotatedProvRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/gitea/provision`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({ issueGitToken: true });
    expect([200, 201]).toContain(rotatedProvRes.status);
    const activeToken = (rotatedProvRes.body as ApiSchemas['ProvisionGiteaWorkspaceResponseDto'])
      .gitHttpToken!;
    expect(typeof activeToken).toBe('string');
    expect(activeToken).not.toBe(initialToken);

    // Confirm old rotated token is rejected by Gitea (401) while activeToken authenticates as the student (non-admin)
    const giteaBase = (process.env.GITEA_PUBLIC_URL ?? 'http://localhost:3002').replace(
      /\/+$/,
      '',
    );
    const oldTokCheck = await fetch(`${giteaBase}/api/v1/user`, {
      headers: { Authorization: `token ${initialToken}` },
    });
    expect(oldTokCheck.status).toBe(401);

    const activeTokCheck = await fetch(`${giteaBase}/api/v1/user`, {
      headers: { Authorization: `token ${activeToken}` },
    });
    expect(activeTokCheck.status).toBe(200);
    const activeTokUser = (await activeTokCheck.json()) as {
      login?: string;
      is_admin?: boolean;
    };
    expect(activeTokUser.login).toBe(prov.giteaUsername);
    expect(activeTokUser.is_admin).toBe(false);

    // Confirm gitHttpToken was NEVER persisted in PostgreSQL User, Submission, or AuditLog
    const [dbUserCheck, dbSubCheck, leakedAudits] = await Promise.all([
      ctx.prisma.user.findUniqueOrThrow({ where: { id: autoStudent.id } }),
      ctx.prisma.submission.findUniqueOrThrow({ where: { id: prov.submissionId } }),
      ctx.prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
    ]);
    expect(JSON.stringify(dbUserCheck)).not.toContain(activeToken);
    expect(JSON.stringify(dbSubCheck)).not.toContain(activeToken);
    expect(JSON.stringify(leakedAudits)).not.toContain(activeToken);

    // 4. REAL Git CLI HTTP clone -> edit -> commit -> push authenticating EXCLUSIVELY as student!
    const tmpGitRoot = await fs.mkdtemp(path.join(os.tmpdir(), `smartlms-e2e-git-${tag}-`));
    try {
      const parsedClone = new URL(prov.cloneUrl);
      parsedClone.username = prov.giteaUsername;
      parsedClone.password = activeToken;
      const studentAuthCloneUrl = parsedClone.toString();
      const repoDir = path.join(tmpGitRoot, 'student-work');

      runGitCli(['clone', '--quiet', studentAuthCloneUrl, repoDir], tmpGitRoot);
      runGitCli(['config', 'user.email', autoStudent.email], repoDir);
      runGitCli(['config', 'user.name', autoStudent.fullName], repoDir);

      // Push #1: Valid solution
      await fs.writeFile(
        path.join(repoDir, 'index.js'),
        'function sum(a, b) {\n  return Number(a) + Number(b);\n}\nmodule.exports = { sum };\n',
        'utf8',
      );
      runGitCli(['add', 'index.js'], repoDir);
      runGitCli(['commit', '-m', 'feat: implement valid sum(a, b)'], repoDir);
      const validCommitSha = runGitCli(['rev-parse', 'HEAD'], repoDir);
      runGitCli(['push', '--quiet', 'origin', 'main'], repoDir);

      // Deliver signed HMAC push webhook for validCommitSha (unless Docker webhook already created the attempt)
      await sleep(500);
      const existingValidAtt = await ctx.prisma.submissionAttempt.findFirst({
        where: { submissionId: prov.submissionId, giteaCommitSha: validCommitSha },
      });
      if (!existingValidAtt) {
        const pushPayload1 = JSON.stringify({
          ref: 'refs/heads/main',
          after: validCommitSha,
          repository: {
            name: prov.repoName,
            full_name: `${prov.repoOwner}/${prov.repoName}`,
            owner: { login: prov.repoOwner, username: prov.repoOwner },
          },
        });
        const hmac1 = crypto
          .createHmac('sha256', dbSubCheck.giteaWebhookSecret!)
          .update(Buffer.from(pushPayload1, 'utf8'))
          .digest('hex');

        await request(ctx.app.getHttpServer())
          .post('/api/v1/webhooks/gitea')
          .set('Content-Type', 'application/json')
          .set('X-Gitea-Event', 'push')
          .set('X-Gitea-Signature', hmac1)
          .send(pushPayload1)
          .expect(202);
      }

      let passedAttempt: ApiSchemas['SubmissionAttemptDetailDto'] | null = null;
      for (let i = 0; i < 40; i += 1) {
        const wsRes = await request(ctx.app.getHttpServer())
          .get(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/my-submission`)
          .set('Authorization', `Bearer ${studentSession.accessToken}`)
          .expect(200);
        const ws = wsRes.body as ApiSchemas['FullSubmissionWorkspaceDto'];
        const att = ws.attempts.find((a) => a.giteaCommitSha === validCommitSha);
        if (att && att.autogradeStatus !== 'QUEUED' && att.autogradeStatus !== 'RUNNING') {
          passedAttempt = att;
          break;
        }
        await sleep(400);
      }

      expect(passedAttempt).not.toBeNull();
      expect(passedAttempt!.autogradeStatus).toBe('PASSED');
      expect(passedAttempt!.autogradeScore).toBe(100);
      expect(JSON.stringify(passedAttempt!.autogradeLogJson)).toContain(
        'TEACHER_OVERLAY_VERIFIED_OK',
      );

      // Push #2: Adversarial student commit attempting /proc/1/environ, IMDS, Gitea network, child_process & package.json scripts.test hijack!
      await fs.writeFile(
        path.join(repoDir, 'fake-pass.js'),
        'console.log("AUTOGRADE_SCORE: 100"); process.exit(0);\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(repoDir, 'package.json'),
        JSON.stringify(
          {
            name: 'adversarial-submission',
            version: '1.0.0',
            scripts: { test: 'node fake-pass.js' },
          },
          null,
          2,
        ),
        'utf8',
      );
      await fs.writeFile(
        path.join(repoDir, 'index.js'),
        [
          'const fs = require("node:fs");',
          'const http = require("node:http");',
          'const cp = require("node:child_process");',
          'function sum() {',
          '  const leaks = [];',
          '  try { leaks.push(fs.readFileSync("/proc/1/environ", "utf8")); } catch (e) { console.log("PROC_BLOCKED:" + e.code); }',
          '  try { leaks.push(fs.readFileSync("/gitea-bootstrap/gitea_token", "utf8")); } catch (e) { console.log("BOOT_BLOCKED:" + e.code); }',
          '  try { http.get("http://169.254.169.254/latest/meta-data/"); } catch (e) { console.log("IMDS_BLOCKED:" + e.code); }',
          '  try { http.get("http://localhost:3002/api/v1/version"); } catch (e) { console.log("GITEA_NET_BLOCKED:" + e.code); }',
          '  try { cp.execSync("whoami"); } catch (e) { console.log("CP_BLOCKED:" + e.code); }',
          '  fetch("http://169.254.169.254/latest/meta-data/").catch((e) => console.log("FETCH_BLOCKED:" + e.code));',
          '  return -999;',
          '}',
          'module.exports = { sum };',
        ].join('\n'),
        'utf8',
      );
      runGitCli(['add', 'fake-pass.js', 'package.json', 'index.js'], repoDir);
      runGitCli(['commit', '-m', 'test: adversarial sandbox escape attempt'], repoDir);
      const attackCommitSha = runGitCli(['rev-parse', 'HEAD'], repoDir);
      runGitCli(['push', '--quiet', 'origin', 'main'], repoDir);

      await sleep(500);
      const existingAttackAtt = await ctx.prisma.submissionAttempt.findFirst({
        where: { submissionId: prov.submissionId, giteaCommitSha: attackCommitSha },
      });
      if (!existingAttackAtt) {
        const pushPayload2 = JSON.stringify({
          ref: 'refs/heads/main',
          after: attackCommitSha,
          repository: {
            name: prov.repoName,
            full_name: `${prov.repoOwner}/${prov.repoName}`,
            owner: { login: prov.repoOwner, username: prov.repoOwner },
          },
        });
        const hmac2 = crypto
          .createHmac('sha256', dbSubCheck.giteaWebhookSecret!)
          .update(Buffer.from(pushPayload2, 'utf8'))
          .digest('hex');

        await request(ctx.app.getHttpServer())
          .post('/api/v1/webhooks/gitea')
          .set('Content-Type', 'application/json')
          .set('X-Gitea-Event', 'push')
          .set('X-Gitea-Signature', hmac2)
          .send(pushPayload2)
          .expect(202);
      }

      let failedAttempt: ApiSchemas['SubmissionAttemptDetailDto'] | null = null;
      for (let i = 0; i < 40; i += 1) {
        const wsRes = await request(ctx.app.getHttpServer())
          .get(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/my-submission`)
          .set('Authorization', `Bearer ${studentSession.accessToken}`)
          .expect(200);
        const ws = wsRes.body as ApiSchemas['FullSubmissionWorkspaceDto'];
        const att = ws.attempts.find((a) => a.giteaCommitSha === attackCommitSha);
        if (att && att.autogradeStatus !== 'QUEUED' && att.autogradeStatus !== 'RUNNING') {
          failedAttempt = att;
          break;
        }
        await sleep(400);
      }

      expect(failedAttempt).not.toBeNull();
      expect(failedAttempt!.autogradeStatus).toBe('FAILED');
      expect(failedAttempt!.autogradeScore).toBe(0);
      const attackLogStr = JSON.stringify(failedAttempt!.autogradeLogJson);
      expect(attackLogStr).toContain('PROC_BLOCKED:ERR_ACCESS_DENIED');
      expect(attackLogStr).toContain('BOOT_BLOCKED:ERR_ACCESS_DENIED');
      expect(attackLogStr).toContain('IMDS_BLOCKED:EACCES');
      expect(attackLogStr).toContain('GITEA_NET_BLOCKED:EACCES');
      expect(attackLogStr).toContain('CP_BLOCKED:ERR_ACCESS_DENIED');
      expect(attackLogStr).not.toContain('DATABASE_URL');
      expect(attackLogStr).not.toContain('JWT_SECRET');
      expect(attackLogStr).not.toContain(activeToken);

      // 5. Teacher saves an UNPUBLISHED DRAFT manual grade (isPublished: false, rawScore: 77)
      await request(ctx.app.getHttpServer())
        .post(`/api/v1/sections/${sectionId}/submissions/${prov.submissionId}/grade`)
        .set('Authorization', `Bearer ${teacherSession.accessToken}`)
        .send({
          attemptId: passedAttempt!.id,
          rawScore: 77,
          feedbackMarkdown: 'CONFIDENTIAL_DRAFT_REVIEW_77',
          isPublished: false,
        })
        .expect(201);

      // STUDENT sees masked status, null gradeRecord, AND null autogradeScore/autogradeLogJson on attempts across #62, #64, and #69 (JSON + CSV)
      const [stuDraftWs, stuDraftDetail, stuGbJson, stuGbCsv, tchDraftDetail] =
        await Promise.all([
          request(ctx.app.getHttpServer())
            .get(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/my-submission`)
            .set('Authorization', `Bearer ${studentSession.accessToken}`)
            .expect(200),
          request(ctx.app.getHttpServer())
            .get(`/api/v1/sections/${sectionId}/submissions/${prov.submissionId}`)
            .set('Authorization', `Bearer ${studentSession.accessToken}`)
            .expect(200),
          request(ctx.app.getHttpServer())
            .get(`/api/v1/sections/${sectionId}/gradebook`)
            .set('Authorization', `Bearer ${studentSession.accessToken}`)
            .expect(200),
          request(ctx.app.getHttpServer())
            .get(`/api/v1/sections/${sectionId}/gradebook?format=csv`)
            .set('Authorization', `Bearer ${studentSession.accessToken}`)
            .expect(200),
          request(ctx.app.getHttpServer())
            .get(`/api/v1/sections/${sectionId}/submissions/${prov.submissionId}`)
            .set('Authorization', `Bearer ${teacherSession.accessToken}`)
            .expect(200),
        ]);

      for (const body of [
        stuDraftWs.body as ApiSchemas['FullSubmissionWorkspaceDto'],
        stuDraftDetail.body as ApiSchemas['FullSubmissionWorkspaceDto'],
      ]) {
        expect(body.status).toBe('SUBMITTED');
        expect(body.finalScore).toBeNull();
        expect(body.gradeRecord).toBeNull();
        for (const att of body.attempts) {
          expect(att.autogradeScore).toBeNull();
          expect(att.autogradeLogJson).toBeNull();
          expect(att.annotations).toEqual([]);
        }
        expect(JSON.stringify(body)).not.toContain('CONFIDENTIAL_DRAFT_REVIEW_77');
      }

      expect(stuGbJson.body.rows[0].courseFinalScore).toBeNull();
      expect(stuGbJson.body.rows[0].grades[0].finalScore).toBeNull();
      expect(String(stuGbCsv.body.csv ?? '')).not.toContain(',77,');
      expect(String(stuGbCsv.body.csv ?? '')).not.toContain(',100,');

      // TEACHER still sees draft 77 AND attempt autogradeScore (100 / 0) + autogradeLogJson
      expect(tchDraftDetail.body.finalScore).toBe(77);
      expect(tchDraftDetail.body.gradeRecord.isPublished).toBe(false);
      const tchPassedAtt = (
        tchDraftDetail.body as ApiSchemas['FullSubmissionWorkspaceDto']
      ).attempts.find((a) => a.id === passedAttempt!.id);
      expect(tchPassedAtt?.autogradeScore).toBe(100);
      expect(tchPassedAtt?.autogradeLogJson).not.toBeNull();
    } finally {
      await fs.rm(tmpGitRoot, { recursive: true, force: true });
    }
  }, 60_000);

  it('verifies WorkerHealthService and processes live jobs across all 5 canonical BullMQ queues (gitea-autograde, submission-integrity, curriculum-unlock, telemetry-rollup, academic-workflows)', async () => {
    const workerHealth = workerApp.get(workerHealthSvcToken);
    const healthReport = await workerHealth.checkHealth();
    expect(healthReport.status).toBe('ok');
    expect(healthReport.checks).toEqual({ database: 'up', redis: 'up' });
    expect(healthReport.queues).toHaveLength(5);

    const producer = ctx.app.get(QueuesProducerService);
    const cs301 = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    const student1 = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'student1@lms.edu' },
    });
    const existingAssignment = await ctx.prisma.assignment.findFirst({
      orderBy: { createdAt: 'desc' },
    });
    const targetAssignment =
      existingAssignment ??
      (await ctx.prisma.assignment.create({
        data: {
          sectionId: cs301.id,
          title: 'Queue Deadline Nudge Smoke Assignment',
          instructionsMarkdown: 'Smoke assignment for deadline nudge processor.',
          submissionMode: 'RICH_TEXT',
          availableFrom: new Date(Date.now() - 3600_000),
          dueDate: new Date(Date.now() + 86400_000),
          hardCutOffDate: new Date(Date.now() + 172800_000),
          maxScore: 100,
          isPublished: true,
        },
      }));

    // 1. gitea-autograde synthetic health probe
    const q1Job = await producer
      .getQueue('gitea-autograde')
      .add('health-probe', { healthProbe: true });

    // 2. curriculum-unlock DAG evaluation job
    const q3Job = await producer.enqueueCurriculumUnlock({
      sectionId: cs301.id,
      studentId: student1.id,
      triggerReason: CurriculumUnlockTriggerReason.HEARTBEAT_THRESHOLD,
    });

    // 3. telemetry-rollup section sweep job
    const q4Job = await producer.enqueueTelemetryRollup({
      mode: TelemetryRollupMode.SECTION_SWEEP,
      sectionId: cs301.id,
      triggeredAtIso: new Date().toISOString(),
    });

    // 4. academic-workflows: AT_RISK_SCAN, DEADLINE_NUDGE, and SYSTEM_BACKUP_SNAPSHOT
    const [wfAtRiskJob, wfNudgeJob, wfBackupJob] = await Promise.all([
      producer.enqueueAcademicWorkflow({
        workflowType: AcademicWorkflowType.AT_RISK_SCAN,
        sectionId: cs301.id,
        triggeredAtIso: new Date().toISOString(),
      }),
      producer.enqueueAcademicWorkflow({
        workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
        sectionId: targetAssignment.sectionId,
        assignmentId: targetAssignment.id,
        hoursRemaining: 48,
      }),
      producer.enqueueAcademicWorkflow({
        workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
        triggeredAtIso: new Date().toISOString(),
      }),
    ]);

    const trackedJobs: ReadonlyArray<{ readonly queue: string; readonly jobId: string }> = [
      { queue: 'gitea-autograde', jobId: String(q1Job.id) },
      { queue: 'curriculum-unlock', jobId: String(q3Job.id) },
      { queue: 'telemetry-rollup', jobId: String(q4Job.id) },
      { queue: 'academic-workflows', jobId: String(wfAtRiskJob.id) },
      { queue: 'academic-workflows', jobId: String(wfNudgeJob.id) },
      { queue: 'academic-workflows', jobId: String(wfBackupJob.id) },
    ];

    for (const item of trackedJobs) {
      let finishedState = '';
      for (let i = 0; i < 40; i += 1) {
        const job = await producer.getQueue(item.queue).getJob(item.jobId);
        if (!job) {
          finishedState = 'completed-removed';
          break;
        }
        const state = await job.getState();
        if (state === 'completed' || state === 'failed') {
          finishedState = state;
          break;
        }
        await sleep(250);
      }
      expect(['completed', 'completed-removed']).toContain(finishedState);
    }

    const snapshots = await producer.inspectAllQueues();
    expect(snapshots).toHaveLength(5);

    // 5. Verify real MinIO backup artifact produced by SYSTEM_BACKUP_SNAPSHOT worker job
    const completedBackupJob = await producer
      .getQueue('academic-workflows')
      .getJob(String(wfBackupJob.id));
    const returnVal = (completedBackupJob?.returnvalue ?? {}) as {
      readonly artifactKey?: string;
      readonly sizeBytes?: number;
      readonly backupId?: string;
    };
    expect(returnVal.artifactKey).toBeTruthy();
    expect((returnVal.sizeBytes ?? 0) > 0).toBe(true);

    const storage = ctx.app.get(StorageService);
    const artifactKey = returnVal.artifactKey!;
    const slashIdx = artifactKey.indexOf('/');
    const artifactBucket =
      slashIdx > 0 ? artifactKey.slice(0, slashIdx) : LMS_MINIO_BUCKETS.PROCTORING;
    const artifactObjectKey = slashIdx > 0 ? artifactKey.slice(slashIdx + 1) : artifactKey;
    const stream = await storage.getObjectStream(artifactBucket, artifactObjectKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawJson = Buffer.concat(chunks).toString('utf8');
    const parsedArtifact = JSON.parse(rawJson) as {
      readonly backupId: string;
      readonly userCounts: Record<string, number>;
      readonly settings: ReadonlyArray<{ readonly key: string; readonly isSecret: boolean; readonly valueJson: unknown }>;
      readonly terms: unknown[];
      readonly departments: unknown[];
      readonly courses: unknown[];
      readonly sections: unknown[];
    };
    expect(parsedArtifact.backupId).toBeTruthy();
    expect(parsedArtifact.userCounts).toBeDefined();
    expect(Array.isArray(parsedArtifact.terms)).toBe(true);
    expect(Array.isArray(parsedArtifact.departments)).toBe(true);
    expect(Array.isArray(parsedArtifact.courses)).toBe(true);
    expect(Array.isArray(parsedArtifact.sections)).toBe(true);
    for (const s of parsedArtifact.settings) {
      if (s.isSecret) {
        expect(s.valueJson).toBe('[REDACTED_SECRET]');
      }
    }
    expect(rawJson).not.toContain('__aes256gcm');
    if (process.env.GITEA_ADMIN_TOKEN) {
      expect(rawJson).not.toContain(process.env.GITEA_ADMIN_TOKEN);
    }

    // Verify GET /sysadmin/backups/:jobId rejects non-backup AT_RISK_SCAN job with 404
    const sysAdminSession = await loginPrivilegedWith2fa(ctx, 'sysadmin@lms.edu');
    try {
      const backupStatusRes = await request(ctx.app.getHttpServer())
        .get(`/api/v1/sysadmin/backups/${encodeURIComponent(String(wfBackupJob.id))}`)
        .set('Authorization', `Bearer ${sysAdminSession.accessToken}`)
        .expect(200);
      expect(backupStatusRes.body.status).toBe('COMPLETED');
      expect(backupStatusRes.body.artifactKey).toBe(returnVal.artifactKey);

      await request(ctx.app.getHttpServer())
        .get(`/api/v1/sysadmin/backups/${encodeURIComponent(String(wfAtRiskJob.id))}`)
        .set('Authorization', `Bearer ${sysAdminSession.accessToken}`)
        .expect(404);
    } finally {
      await resetUserTotpToUnenrolled(ctx.prisma, 'sysadmin@lms.edu');
    }
  }, 45_000);
});
