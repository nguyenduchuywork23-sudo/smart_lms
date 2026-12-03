import * as crypto from 'crypto';
import request from 'supertest';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import {
  AuthenticatedTestSession,
  createE2eTestApp,
  E2eContext,
  loginPrivilegedWith2fa,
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

describe('EPIC 5 (US-018 -> US-021): Curriculum Builder, Conditional Unlock DAG & Video/Quiz Telemetry', () => {
  let ctx: E2eContext;
  let adminSession: AuthenticatedTestSession;
  let teacherSession: AuthenticatedTestSession;
  let studentSession: AuthenticatedTestSession;

  let isolatedSectionId = '';
  let publishedModuleId = '';
  let videoLessonId = '';
  let quizLessonId = '';
  let gatedMarkdownLessonId = '';
  let gatedAssignmentId = '';

  beforeAll(async () => {
    ctx = await createE2eTestApp();
    adminSession = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    teacherSession = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    studentSession = await loginStandardUser(ctx.app, 'student1@lms.edu');

    // Create an isolated CourseSection for deterministic curriculum & telemetry assertions
    const seededSection = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });

    const suffix = Date.now().toString().slice(-5);
    const secRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/sections')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        courseId: seededSection.courseId,
        termId: seededSection.termId,
        sectionCode: `CS301-CUR-${suffix}`,
        capacity: 30,
        status: 'IN_PROGRESS',
      })
      .expect(201);

    isolatedSectionId = (secRes.body as { id: string }).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${isolatedSectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [
          { userId: teacherSession.user.id, sectionRole: 'TEACHER' },
          { userId: studentSession.user.id, sectionRole: 'STUDENT' },
        ],
        overrideCapacity: false,
      })
      .expect(201);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('US-018: authors Modules & multi-type Lessons (VIDEO via S3 PUT, QUIZ, MARKDOWN, Drafts) and scrubs quiz answers & drafts for STUDENT', async () => {
    // 1. Create published Module 1 and unpublished Draft Module 2
    const mod1Res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/modules`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Module 1: Raft Consensus Mastery',
        description: 'Leader election and log safety',
        orderIndex: 0,
        isPublished: true,
      })
      .expect(201);
    publishedModuleId = (mod1Res.body as ApiSchemas['ModuleResponseDto']).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/modules`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Module 2: Hidden Instructor Draft',
        orderIndex: 1,
        isPublished: false,
      })
      .expect(201);

    // 2. Upload synthetic MP4 lecture object directly to MinIO lms-curriculum bucket
    const mp4Bytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypmp42', 'ascii'),
      Buffer.alloc(128, 0x42),
    ]);
    const mp4Sha256 = crypto.createHash('sha256').update(mp4Bytes).digest('hex');

    const presignRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/storage/presign-upload')
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        context: 'CURRICULUM',
        sectionId: isolatedSectionId,
        fileName: 'lecture-01-raft.mp4',
        mimeType: 'video/mp4',
        fileSize: mp4Bytes.byteLength,
        sha256: mp4Sha256,
      })
      .expect(201);

    const presigned = presignRes.body as ApiSchemas['PresignUploadResponseDto'];
    expect(presigned.bucket).toBe('lms-curriculum');

    const putRes = await fetch(presigned.uploadUrl, {
      method: 'PUT',
      headers: buildSignedPutHeaders(presigned.uploadUrl, 'video/mp4', mp4Sha256),
      body: new Uint8Array(mp4Bytes),
    });
    expect(putRes.status).toBeGreaterThanOrEqual(200);
    expect(putRes.status).toBeLessThan(300);

    // 3. Create VIDEO lesson (60s duration, 85% requiredWatchPercent)
    const videoRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/modules/${publishedModuleId}/lessons`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Lecture 1: Leader Election Video',
        type: 'VIDEO',
        minioObjectKey: presigned.minioKey,
        mediaDurationSec: 60,
        requiredWatchPercent: 85,
        orderIndex: 0,
        isPublished: true,
      })
      .expect(201);
    videoLessonId = (videoRes.body as ApiSchemas['LessonResponseDto']).id;

    // 4. Create QUIZ lesson (80% minPassScore)
    const quizRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/modules/${publishedModuleId}/lessons`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Quiz 1: Consensus Safety Check',
        type: 'QUIZ',
        minPassScore: 80,
        requiredWatchPercent: 85,
        orderIndex: 1,
        isPublished: true,
        quizSchemaJson: {
          timeLimitSec: 600,
          questions: [
            {
              id: 'q1',
              prompt: 'How many leaders can exist in a single Raft term?',
              points: 50,
              options: [
                { id: 'opt-1', text: 'At most one leader per term' },
                { id: 'opt-2', text: 'Two co-leaders' },
              ],
              correctOptionIds: ['opt-1'],
            },
            {
              id: 'q2',
              prompt: 'What quorum size is required in a 5-node cluster?',
              points: 50,
              options: [
                { id: 'opt-a', text: '2 nodes' },
                { id: 'opt-b', text: '3 nodes' },
              ],
              correctOptionIds: ['opt-b'],
            },
          ],
        },
      })
      .expect(201);
    quizLessonId = (quizRes.body as ApiSchemas['LessonResponseDto']).id;

    // 5. Create MARKDOWN lesson (will be gated behind VIDEO + QUIZ) & an unpublished Draft lesson
    const mdRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/modules/${publishedModuleId}/lessons`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Lesson 3: Advanced Log Compaction',
        type: 'MARKDOWN',
        contentMarkdown: '# Snapshotting & Log Compaction\nUnlocked mastery notes.',
        requiredWatchPercent: 85,
        orderIndex: 2,
        isPublished: true,
      })
      .expect(201);
    gatedMarkdownLessonId = (mdRes.body as ApiSchemas['LessonResponseDto']).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/modules/${publishedModuleId}/lessons`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Lesson 4: Unpublished Draft Notes',
        type: 'MARKDOWN',
        contentMarkdown: 'Secret instructor draft',
        orderIndex: 3,
        isPublished: false,
      })
      .expect(201);

    // 6. Verify STUDENT curriculum view hides drafts and strips correctOptionIds
    const studentTreeRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${isolatedSectionId}/curriculum`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .expect(200);

    const studentTree = studentTreeRes.body as ApiSchemas['CurriculumTreeResponseDto'];
    expect(studentTree.modules).toHaveLength(1);
    expect(studentTree.modules[0]!.lessons).toHaveLength(3);

    const serializedStudentTree = JSON.stringify(studentTree);
    expect(serializedStudentTree).not.toContain('Hidden Instructor Draft');
    expect(serializedStudentTree).not.toContain('Unpublished Draft Notes');
    expect(serializedStudentTree).not.toContain('correctOptionIds');
  });

  it('US-019: enforces DAG cycle detection (400 PREREQUISITE_DAG_CYCLE_DETECTED) and blocks locked Lessons & Assignments with 403', async () => {
    const now = Date.now();
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        moduleId: publishedModuleId,
        title: 'Gated Consensus Reflection',
        instructionsMarkdown: 'Write a summary after completing Lecture 1 and Quiz 1.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        isPublished: true,
      })
      .expect(201);
    gatedAssignmentId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // Gate Lesson 3 behind Video (>=85% watch) AND Quiz (>=80% score)
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/unlock-rules`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        targetType: 'LESSON',
        targetLessonId: gatedMarkdownLessonId,
        ruleOperator: 'AND',
        sourceLessonId: videoLessonId,
        minWatchPercent: 85,
        conditionsJson: [
          { sourceLessonId: videoLessonId, minWatchPercent: 85 },
          { sourceLessonId: quizLessonId, minQuizScore: 80 },
        ],
      })
      .expect(201);

    // Gate Assignment behind Lesson 3 / Quiz 1
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/unlock-rules`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        targetType: 'ASSIGNMENT',
        targetAssignmentId: gatedAssignmentId,
        ruleOperator: 'AND',
        sourceLessonId: quizLessonId,
        minQuizScore: 80,
        conditionsJson: [
          { sourceLessonId: videoLessonId, minWatchPercent: 85 },
          { sourceLessonId: quizLessonId, minQuizScore: 80 },
        ],
      })
      .expect(201);

    // Attempt circular dependency: Video Lesson depends on Gated Markdown Lesson (which already depends on Video Lesson!)
    const cycleRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/unlock-rules`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        targetType: 'LESSON',
        targetLessonId: videoLessonId,
        ruleOperator: 'AND',
        sourceLessonId: gatedMarkdownLessonId,
        minWatchPercent: 50,
      })
      .expect(400);

    expect(cycleRes.body.errorCode).toBe('PREREQUISITE_DAG_CYCLE_DETECTED');

    // Student attempts to fetch locked Lesson 3 content -> 403 CONTENT_LOCKED_BY_PREREQUISITE
    const lockedLessonRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${isolatedSectionId}/lessons/${gatedMarkdownLessonId}/content`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .expect(403);
    expect(lockedLessonRes.body.errorCode).toBe('CONTENT_LOCKED_BY_PREREQUISITE');

    // Student attempts to submit to gated Assignment -> 403 CONTENT_LOCKED_BY_PREREQUISITE
    const lockedAsgnSubmit = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/assignments/${gatedAssignmentId}/submit-text`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({ richTextContent: 'Bypassing prerequisites attempt' })
      .expect(403);
    expect(lockedAsgnSubmit.body.errorCode).toBe('CONTENT_LOCKED_BY_PREREQUISITE');
  });

  it('US-020 & US-021: streams S3 Range bytes, rejects spoofed fast-forward jumps, credits attendance, and unlocks Lesson & Assignment in real time', async () => {
    // 1. Fetch unlocked Video Lesson content & verify MinIO HTTP 206 Partial Content Range streaming
    const videoContentRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${isolatedSectionId}/lessons/${videoLessonId}/content`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .expect(200);

    const streamingUrl = videoContentRes.body.streamingUrl as string;
    expect(typeof streamingUrl).toBe('string');

    const rangeRes = await fetch(streamingUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-15' },
    });
    expect(rangeRes.status).toBe(206);

    // 2. Spoofed fast-forward jump (0 -> 60s in one heartbeat > 45s max) -> 400
    const spoofRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/lessons/${videoLessonId}/heartbeat`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({
        startSec: 0,
        endSec: 60,
        currentPosSec: 60,
        playbackRate: 1,
      })
      .expect(400);
    expect(spoofRes.body.errorCode).toBe('TELEMETRY_FAST_FORWARD_SPOOF_DETECTED');

    // 3. Valid sequential video heartbeats: 0->30s (50%), then 30->54s (90% >= 85% threshold!)
    const hb1 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/lessons/${videoLessonId}/heartbeat`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({ startSec: 0, endSec: 30, currentPosSec: 30, playbackRate: 1 })
      .expect(200);
    expect(hb1.body.watchPercent).toBe(50);
    expect(hb1.body.attendanceCredited).toBe(false);

    const hb2 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/lessons/${videoLessonId}/heartbeat`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({ startSec: 30, endSec: 54, currentPosSec: 54, playbackRate: 1.25 })
      .expect(200);
    expect(hb2.body.watchPercent).toBe(90);
    expect(hb2.body.attendanceCredited).toBe(true);

    // Lesson 3 must STILL be locked because AND condition #2 (Quiz >= 80%) is not yet met
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${isolatedSectionId}/lessons/${gatedMarkdownLessonId}/content`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .expect(403);

    // 4. Failing Quiz Attempt (50% < 80%) -> still locked
    const failQuiz = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/lessons/${quizLessonId}/quiz-attempt`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({
        answers: [
          { questionId: 'q1', selectedOptionIds: ['opt-1'] },
          { questionId: 'q2', selectedOptionIds: ['opt-a'] },
        ],
      })
      .expect(201);
    expect(failQuiz.body.attemptScorePercent).toBe(50);
    expect(failQuiz.body.passed).toBe(false);

    // 5. Passing Quiz Attempt (100% >= 80%) -> triggers real-time unlock of Lesson 3 AND Assignment!
    const passQuiz = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/lessons/${quizLessonId}/quiz-attempt`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({
        answers: [
          { questionId: 'q1', selectedOptionIds: ['opt-1'] },
          { questionId: 'q2', selectedOptionIds: ['opt-b'] },
        ],
      })
      .expect(201);
    expect(passQuiz.body.attemptScorePercent).toBe(100);
    expect(passQuiz.body.passed).toBe(true);
    expect(passQuiz.body.attendanceCredited).toBe(true);

    // 6. Lesson 3 AND Gated Assignment are now unlocked!
    const unlockedLessonRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${isolatedSectionId}/lessons/${gatedMarkdownLessonId}/content`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .expect(200);
    expect(unlockedLessonRes.body.contentMarkdown).toContain('Snapshotting & Log Compaction');

    const unlockedSubmitRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${isolatedSectionId}/assignments/${gatedAssignmentId}/submit-text`)
      .set('Authorization', `Bearer ${studentSession.accessToken}`)
      .send({ richTextContent: '# Unlocked Reflection\nCompleted after mastering Raft.' })
      .expect(201);
    expect(unlockedSubmitRes.body.attemptNumber).toBe(1);

    // 7. Teacher inspects Telemetry Attendance Matrix (US-021)
    const matrixRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${isolatedSectionId}/telemetry/attendance`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .expect(200);

    const matrix = matrixRes.body as ApiSchemas['SectionAttendanceMatrixResponseDto'];
    const stuRow = matrix.students.find((s) => s.studentId === studentSession.user.id);
    expect(stuRow).toBeDefined();
    expect(stuRow!.creditedLessonsCount).toBeGreaterThanOrEqual(2);
    expect(stuRow!.totalWatchedSeconds).toBeGreaterThanOrEqual(54);
    expect(stuRow!.attendanceRate).toBeGreaterThan(60);
  });
});
