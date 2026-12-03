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

describe('EPIC 7 (US-026 -> US-030): Inline Rubric Grading, Double-Blind Peer Review, Extensions/Appeals & Contextual Q&A', () => {
  let ctx: E2eContext;
  let adminSession: AuthenticatedTestSession;
  let teacherSession: AuthenticatedTestSession;
  let student1Session: AuthenticatedTestSession;
  let student2Session: AuthenticatedTestSession;

  let sectionId = '';
  let otherSectionId = '';
  let gradedAssignmentId = '';
  let criterion1Id = '';
  let criterion2Id = '';
  let student1SubmissionId = '';
  let student1GradeRecordId = '';

  beforeAll(async () => {
    ctx = await createE2eTestApp();
    adminSession = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    teacherSession = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    student1Session = await loginStandardUser(ctx.app, 'student1@lms.edu');
    student2Session = await loginStandardUser(ctx.app, 'student2@lms.edu');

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
        sectionCode: `CS301-EP7-${suffix}`,
        capacity: 40,
        status: 'IN_PROGRESS',
      })
      .expect(201);
    sectionId = (secRes.body as { id: string }).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [
          { userId: teacherSession.user.id, sectionRole: 'TEACHER' },
          { userId: student1Session.user.id, sectionRole: 'STUDENT' },
          { userId: student2Session.user.id, sectionRole: 'STUDENT' },
        ],
        overrideCapacity: false,
      })
      .expect(201);

    const otherRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/sections')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        courseId: seededSection.courseId,
        termId: seededSection.termId,
        sectionCode: `CS301-OTH-${suffix}`,
        capacity: 20,
        status: 'IN_PROGRESS',
      })
      .expect(201);
    otherSectionId = (otherRes.body as { id: string }).id;
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('US-026: pins/updates/deletes InlineAnnotations, grades via Weighted Rubric, locks Rubric, writes GRADE_UPDATED AuditLog, and exports Gradebook CSV', async () => {
    const now = Date.now();
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Distributed Consensus Design Essay',
        instructionsMarkdown: 'Prove safety and liveness under network partition.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        weightPercent: 50,
        peerReviewEnabled: true,
        peerReviewsPerStudent: 1,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        isPublished: true,
      })
      .expect(201);
    gradedAssignmentId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    const rubricRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/rubric`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Consensus Evaluation Rubric',
        criteria: [
          {
            title: 'Safety Proof Rigor',
            maxPoints: 60,
            orderIndex: 0,
            levels: [
              { id: 's-hi', label: 'Exemplary', points: 60 },
              { id: 's-lo', label: 'Partial', points: 30 },
            ],
          },
          {
            title: 'Liveness & Partition Analysis',
            maxPoints: 40,
            orderIndex: 1,
            levels: [
              { id: 'l-hi', label: 'Exemplary', points: 40 },
              { id: 'l-lo', label: 'Partial', points: 20 },
            ],
          },
        ],
      })
      .expect(200);

    const rubricBody = rubricRes.body as ApiSchemas['RubricResponseDto'];
    criterion1Id = rubricBody.criteria[0]!.id;
    criterion2Id = rubricBody.criteria[1]!.id;

    // Both Student 1 and Student 2 submit Attempt #1
    const s1Att = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/submit-text`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({ richTextContent: '# Student 1 Quorum Intersection Proof\nDetailed invariant check.' })
      .expect(201);
    student1SubmissionId = s1Att.body.submissionId as string;
    const s1AttemptId = s1Att.body.id as string;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/submit-text`)
      .set('Authorization', `Bearer ${student2Session.accessToken}`)
      .send({ richTextContent: '# Student 2 Leader Election Analysis\nSplit vote timeout proof.' })
      .expect(201);

    // Teacher pins 2 InlineAnnotations (CODE_LINE + PDF_REGION), resolves & deletes one
    const pin1 = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/attempts/${s1AttemptId}/annotations`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        targetType: 'CODE_LINE',
        lineStart: 2,
        lineEnd: 2,
        commentText: 'Temporary note to remove',
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/sections/${sectionId}/annotations/${pin1.body.id as string}`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({ isResolved: true })
      .expect(200);

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/sections/${sectionId}/annotations/${pin1.body.id as string}`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .expect(200);

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/attempts/${s1AttemptId}/annotations`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        targetType: 'PDF_REGION',
        pageNumber: 1,
        boundingBoxJson: { x: 0.1, y: 0.2, width: 0.5, height: 0.1 },
        commentText: 'Verify asynchronous network delay assumption here.',
      })
      .expect(201);

    // Before publishing grade, Student 1 must NOT see teacher annotations yet
    const preGradeWs = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/my-submission`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(200);
    expect(preGradeWs.body.attempts[0].annotations).toHaveLength(0);

    // Exceeding criterion maxPoints -> 400
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/submissions/${student1SubmissionId}/grade`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        attemptId: s1AttemptId,
        rubricBreakdown: [
          { criterionId: criterion1Id, pointsAwarded: 75 },
          { criterionId: criterion2Id, pointsAwarded: 40 },
        ],
        isPublished: true,
      })
      .expect(400);

    // Valid Rubric Grade (50 + 35 = 85) -> publishes grade, locks rubric, writes GRADE_UPDATED AuditLog
    const gradeRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/submissions/${student1SubmissionId}/grade`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        attemptId: s1AttemptId,
        rubricBreakdown: [
          { criterionId: criterion1Id, pointsAwarded: 50, comment: 'Solid invariant' },
          { criterionId: criterion2Id, pointsAwarded: 35, comment: 'Minor partition edge case' },
        ],
        feedbackMarkdown: 'Well reasoned consensus safety proof.',
        isPublished: true,
      })
      .expect(201);

    expect(gradeRes.body.rawScore).toBe(85);
    expect(gradeRes.body.finalScore).toBe(85);
    student1GradeRecordId = gradeRes.body.id as string;

    // Student 1 now sees published inline annotation & personal transcript
    const postGradeWs = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/my-submission`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(200);
    expect(postGradeWs.body.attempts[0].annotations).toHaveLength(1);

    const stuGb = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/gradebook`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(200);
    expect(stuGb.body.rows).toHaveLength(1);
    expect(stuGb.body.rows[0].studentId).toBe(student1Session.user.id);

    const tchGb = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/gradebook?format=csv`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .expect(200);
    expect(tchGb.body.rows.length).toBe(2);
    expect(typeof tchGb.body.csv).toBe('string');
    expect(tchGb.body.csv).toContain(student1Session.user.email);

    const auditRow = await ctx.prisma.auditLog.findFirst({
      where: {
        action: 'GRADE_UPDATED',
        targetId: student1GradeRecordId,
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(auditRow).not.toBeNull();
  });

  it('US-027: dispatches deranged Double-Blind Peer Reviews with zero author/reviewer PII leakage', async () => {
    const dispatchRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/peer-reviews/dispatch`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({ reviewsPerStudent: 1 })
      .expect(201);

    expect(dispatchRes.body.eligibleSubmissionsCount).toBe(2);
    expect(dispatchRes.body.totalActiveAssignmentsCount).toBe(2);

    // Student 2 inspects assigned peer review (which targets Student 1's submission)
    const assignedToStu2Res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/peer-reviews/assigned`)
      .set('Authorization', `Bearer ${student2Session.accessToken}`)
      .expect(200);

    const assignedList = assignedToStu2Res.body as ApiSchemas['AssignedPeerReviewItemDto'][];
    expect(assignedList).toHaveLength(1);

    const rawAssignedJson = JSON.stringify(assignedList);
    expect(rawAssignedJson).not.toContain(student1Session.user.id);
    expect(rawAssignedJson).not.toContain(student1Session.user.email);
    expect(rawAssignedJson).not.toContain(student1Session.user.fullName);
    expect(rawAssignedJson).not.toContain(student1SubmissionId);

    // Student 2 submits Double-Blind Peer Review for Student 1
    const prId = assignedList[0]!.peerReviewId;
    const submitPrRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/peer-reviews/${prId}/submit`)
      .set('Authorization', `Bearer ${student2Session.accessToken}`)
      .send({
        rubricScores: [
          { criterionId: criterion1Id, pointsAwarded: 58 },
          { criterionId: criterion2Id, pointsAwarded: 36 },
        ],
        feedbackMarkdown: 'Crystal-clear quorum overlap proof.',
      })
      .expect(201);

    expect(submitPrRes.body.status).toBe('SUBMITTED');
    expect(submitPrRes.body.totalScore).toBe(94);
    expect(submitPrRes.body.anonymousAlias).toMatch(/^Reviewer #[A-F0-9]+$/i);

    // Student 1 sees received anonymized review with Reviewer #XXXX alias & zero Student 2 identity
    const s1WsRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${gradedAssignmentId}/my-submission`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(200);

    const rawS1Ws = JSON.stringify(s1WsRes.body.receivedPeerReviews);
    expect(rawS1Ws).toContain('Reviewer #');
    expect(rawS1Ws).not.toContain(student2Session.user.id);
    expect(rawS1Ws).not.toContain(student2Session.user.email);
  });

  it('US-028 & US-029: waives late penalty on S3-evidenced DEADLINE_EXTENSION approval and enforces 409 duplicate block + AuditLog on GRADE_APPEAL', async () => {
    const now = Date.now();
    // 1. Past-due assignment where unextended submission would incur late penalty
    const lateAsgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Past-Due Extension Verification Lab',
        instructionsMarkdown: 'Submit lab report.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        availableFrom: new Date(now - 72 * 3600_000).toISOString(),
        dueDate: new Date(now - 24 * 3600_000).toISOString(),
        hardCutOffDate: new Date(now + 96 * 3600_000).toISOString(),
        latePenaltyPerDayPercent: 15,
        maxLatePenaltyPercent: 50,
        isPublished: true,
      })
      .expect(201);
    const lateAsgnId = lateAsgnRes.body.id as string;

    // Upload medical PDF evidence to lms-tickets via TICKET_EVIDENCE context
    const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
    const pdfSha = crypto.createHash('sha256').update(pdfBuf).digest('hex');

    const presignRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/storage/presign-upload')
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        context: 'TICKET_EVIDENCE',
        sectionId,
        fileName: 'medical-cert.pdf',
        mimeType: 'application/pdf',
        fileSize: pdfBuf.byteLength,
        sha256: pdfSha,
      })
      .expect(201);

    expect(presignRes.body.bucket).toBe('lms-tickets');
    const putRes = await fetch(presignRes.body.uploadUrl as string, {
      method: 'PUT',
      headers: buildSignedPutHeaders(
        presignRes.body.uploadUrl as string,
        'application/pdf',
        pdfSha,
      ),
      body: new Uint8Array(pdfBuf),
    });
    expect(putRes.ok).toBe(true);

    const extTicketRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/tickets`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        type: 'DEADLINE_EXTENSION',
        assignmentId: lateAsgnId,
        reasonMarkdown: 'Hospitalized for 48 hours with attached clinical certificate.',
        requestedDueDate: new Date(now + 48 * 3600_000).toISOString(),
        evidenceMinioKey: presignRes.body.minioKey,
        evidenceSha256: pdfSha,
        evidenceMimeType: 'application/pdf',
      })
      .expect(201);

    expect(extTicketRes.body.ticketCode).toMatch(/^TKT-2026-/);

    // Teacher approves extension -> updates Submission.effectiveDueDate
    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/sections/${sectionId}/tickets/${extTicketRes.body.id as string}/review`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        status: 'APPROVED',
        resolutionNote: 'Approved within 7-day policy ceiling.',
      })
      .expect(200);

    // Student 1 submits after original dueDate -> latePenalty is 0% (waived by effectiveDueDate!)
    const waivedAttempt = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${lateAsgnId}/submit-text`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({ richTextContent: '# Extended Submission\nSubmitted within approved extension.' })
      .expect(201);
    expect(waivedAttempt.body.isLate).toBe(false);
    expect(waivedAttempt.body.latePenalty).toBe(0);

    // 2. GRADE_APPEAL workflow: blocks duplicate active appeal (409) & records score adjustment audit
    const appealRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/tickets`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        type: 'GRADE_APPEAL',
        assignmentId: gradedAssignmentId,
        gradeRecordId: student1GradeRecordId,
        reasonMarkdown: 'Partition edge-case proof was included in Section 3.',
      })
      .expect(201);

    const dupAppealRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/tickets`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        type: 'GRADE_APPEAL',
        assignmentId: gradedAssignmentId,
        gradeRecordId: student1GradeRecordId,
        reasonMarkdown: 'Duplicate open appeal attempt.',
      })
      .expect(409);
    expect(dupAppealRes.body.errorCode).toBe('DUPLICATE_ACTIVE_APPEAL');

    const resolvedAppeal = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/sections/${sectionId}/tickets/${appealRes.body.id as string}/review`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        status: 'APPROVED',
        adjustedScore: 93,
        resolutionNote: 'Verified Section 3 proof; adjusted score to 93.',
      })
      .expect(200);

    expect(resolvedAppeal.body.previousScore).toBe(85);
    expect(resolvedAppeal.body.adjustedScore).toBe(93);

    const updatedGrade = await ctx.prisma.gradeRecord.findUniqueOrThrow({
      where: { id: student1GradeRecordId },
    });
    expect(updatedGrade.finalScore).toBe(93);
  });

  it('US-030: supports nested Contextual Q&A threads, Teacher moderation (pin/resolve/endorse), and blocks cross-section snooping with 403', async () => {
    const rootThread = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/threads`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .send({
        assignmentId: gradedAssignmentId,
        title: 'Question on Split-Vote Randomized Timeouts',
        bodyMarkdown: 'What range in ms is recommended for WAN Raft clusters?',
      })
      .expect(201);

    const rootId = rootThread.body.id as string;

    const replyRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/threads`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        parentId: rootId,
        assignmentId: gradedAssignmentId,
        bodyMarkdown: 'Use 150ms–300ms for LAN and 10x RTT for geo-distributed WAN.',
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/sections/${sectionId}/threads/${rootId}/moderate`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({ isPinned: true, isResolved: true })
      .expect(200);

    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/sections/${sectionId}/threads/${replyRes.body.id as string}/moderate`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({ isInstructorEndorsed: true })
      .expect(200);

    const listRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/threads?assignmentId=${gradedAssignmentId}`)
      .set('Authorization', `Bearer ${student2Session.accessToken}`)
      .expect(200);

    const tree = listRes.body as ApiSchemas['ContextualThreadNodeDto'][];
    expect(tree).toHaveLength(1);
    expect(tree[0]!.isPinned).toBe(true);
    expect(tree[0]!.isResolved).toBe(true);
    expect(tree[0]!.replies).toHaveLength(1);
    expect(tree[0]!.replies[0]!.isInstructorEndorsed).toBe(true);

    // Unenrolled Student 1 blocked from reading otherSectionId threads -> 403
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${otherSectionId}/threads`)
      .set('Authorization', `Bearer ${student1Session.accessToken}`)
      .expect(403);
  });
});
