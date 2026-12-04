import { expect, test } from '@playwright/test';
import {
  API_BASE_URL,
  generateFreshRfc6238Totp,
  screenshotFilePath,
  SHARED_SEED_PASSWORD,
} from './helpers/totp-util';
import { reset2faForPlaywrightOnboarding } from './helpers/db-e2e-setup';

async function authenticatePrivilegedViaApi(email: string): Promise<string> {
  await reset2faForPlaywrightOnboarding(email);
  const loginRes = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: SHARED_SEED_PASSWORD }),
  });
  const loginBody = (await loginRes.json()) as {
    accessToken: string;
    preAuthToken?: string;
  };
  const preToken = loginBody.preAuthToken ?? loginBody.accessToken;

  const setupRes = await fetch(`${API_BASE_URL}/auth/2fa/setup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${preToken}`,
    },
    body: JSON.stringify({}),
  });
  const setupBody = (await setupRes.json()) as { secret: string };
  const code = await generateFreshRfc6238Totp(setupBody.secret, 'totp-06');

  const enableRes = await fetch(`${API_BASE_URL}/auth/2fa/enable`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${preToken}`,
    },
    body: JSON.stringify({ code }),
  });
  const enableBody = (await enableRes.json()) as { accessToken: string };
  return enableBody.accessToken;
}

async function setupGoldenSection(): Promise<{
  sectionId: string;
  sectionCode: string;
  student2Token: string;
}> {
  const adminToken = await authenticatePrivilegedViaApi('admin@lms.edu');

  const [tchLogin, stu1Login, stu2Login, cs301SectionsRes] = await Promise.all([
    fetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'teacher@lms.edu', password: SHARED_SEED_PASSWORD }),
    }),
    fetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student1@lms.edu', password: SHARED_SEED_PASSWORD }),
    }),
    fetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'student2@lms.edu', password: SHARED_SEED_PASSWORD }),
    }),
    fetch(`${API_BASE_URL}/admin/sections`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
  ]);

  const tch = (await tchLogin.json()) as { user: { id: string } };
  const stu1 = (await stu1Login.json()) as { user: { id: string } };
  const stu2 = (await stu2Login.json()) as { accessToken: string; user: { id: string } };
  const adminSections = (await cs301SectionsRes.json()) as Array<{
    sectionCode: string;
    courseId: string;
    termId: string;
  }>;
  const seedSec =
    adminSections.find((s) => s.sectionCode === 'CS301-01') ?? adminSections[0]!;

  const tag = Date.now().toString().slice(-4);
  const sectionCode = `CS301-GLD-${tag}`;
  const createSecRes = await fetch(`${API_BASE_URL}/admin/sections`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      courseId: seedSec.courseId,
      termId: seedSec.termId,
      sectionCode,
      capacity: 40,
      status: 'IN_PROGRESS',
    }),
  });
  const createdSec = (await createSecRes.json()) as { id: string };

  await fetch(`${API_BASE_URL}/admin/sections/${createdSec.id}/enrollments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      enrollments: [
        { userId: tch.user.id, sectionRole: 'TEACHER' },
        { userId: stu1.user.id, sectionRole: 'STUDENT' },
        { userId: stu2.user.id, sectionRole: 'STUDENT' },
      ],
      overrideCapacity: false,
    }),
  });

  return {
    sectionId: createdSec.id,
    sectionCode,
    student2Token: stu2.accessToken,
  };
}

test.describe('US-026..US-034: Golden End-to-End Cross-Role Lifecycle (Teacher <-> Student Grading, Peer Review, Tickets, Forum & Proctoring)', () => {
  test('completes full cross-role academic lifecycle from Proctored Quiz & Submissions through Inline Rubric Grading, Peer Review, S3 Ticket & Transcript', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    test.setTimeout(120_000);
    const { sectionId, student2Token } = await setupGoldenSection();
    const tag = Date.now().toString().slice(-4);
    const moduleTitle = `Golden Module ${tag}`;
    const proctoredQuizTitle = `Proctored Exam ${tag}`;
    const essayTitle = `Peer Essay ${tag}`;

    // =========================================================================
    // PHASE 1: TEACHER AUTHORS PROCTORED QUIZ + PEER-REVIEWED RUBRIC ASSIGNMENT
    // =========================================================================
    await page.goto('/login');
    await page.getByTestId('login-email-input').fill('teacher@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/teacher/);

    await page.goto(`/teacher/sections/${sectionId}`);
    await expect(page.getByTestId('teacher-section-workspace')).toBeVisible();

    await page.getByTestId('create-module-title-input').fill(moduleTitle);
    await page.getByTestId('create-module-submit-btn').click();
    await expect(page.getByRole('heading', { name: moduleTitle })).toBeVisible();

    // Add Proctored QUIZ Lesson (US-031)
    await page.getByTestId('open-add-lesson-btn-0').click();
    await expect(page.getByTestId('create-lesson-dialog')).toBeVisible();
    await page.getByTestId('create-lesson-title-input').fill(proctoredQuizTitle);
    await page.getByTestId('create-lesson-type-select').selectOption('QUIZ');
    await page.getByTestId('create-lesson-proctoring-switch').click();
    await page.getByTestId('create-lesson-submit-btn').click();
    await expect(page.getByTestId(`teacher-lesson-row-${proctoredQuizTitle}`)).toBeVisible();

    // Add Peer-Reviewed Assignment + Weighted Rubric (US-022, US-026, US-027)
    await page.getByTestId('teacher-tab-assignments').click();
    await page.getByTestId('create-assignment-title-input').fill(essayTitle);
    await page.getByTestId('create-assignment-mode-select').selectOption('RICH_TEXT');
    await page.getByTestId('create-assignment-peer-switch').click();
    await page.getByTestId('create-assignment-submit-btn').click();
    await expect(page.getByTestId(`teacher-assignment-card-${essayTitle}`)).toBeVisible();

    await page.getByTestId(`open-rubric-btn-${essayTitle}`).click();
    await expect(page.getByTestId('rubric-matrix-dialog')).toBeVisible();
    await page.getByTestId('save-rubric-submit-btn').click();
    await expect(page.getByTestId('rubric-matrix-dialog')).toBeHidden();

    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);

    // =========================================================================
    // PHASE 2: STUDENT 1 COMPLETES PROCTORED QUIZ, SUBMITS ESSAY, TICKET & Q&A
    // =========================================================================
    await page.getByTestId('login-email-input').fill('student1@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/student\/dashboard/);

    await page.goto(`/student/sections/${sectionId}`);
    await expect(page.getByTestId('student-section-workspace')).toBeVisible();

    // Open Proctored Quiz -> Capture S3 Webcam Snapshot + Focus Blur + Submit Quiz (US-031)
    await page.getByTestId(`student-lesson-btn-${proctoredQuizTitle}`).click();
    await expect(page.getByTestId('exam-integrity-monitor')).toBeVisible();
    await page.getByTestId('proctoring-capture-snapshot-btn').click();
    await expect(page.getByTestId('proctoring-snapshot-count')).toHaveText('1', {
      timeout: 15_000,
    });
    await page.getByTestId('proctoring-simulate-blur-btn').click();
    await page.getByTestId('quiz-option-q1-opt-a').check();
    await page.getByTestId('submit-quiz-attempt-btn').click();
    await expect(page.getByTestId('student-quiz-result-banner')).toContainText('PASSED');

    // Submit Essay Attempt #1 as Student 1 (and Student 2 via API for peer derangement)
    await page.getByTestId(`student-assignment-card-${essayTitle}`).click();
    await page
      .getByTestId('richtext-editor-textarea')
      .fill('# Distributed Raft Proof\nSafety holds across arbitrary partitions.');
    await page.getByTestId('richtext-submit-final-btn').click();
    await expect(page.getByTestId('richtext-attempt-receipt-1')).toBeVisible();

    const asgnListRes = await fetch(`${API_BASE_URL}/sections/${sectionId}/assignments`, {
      headers: { Authorization: `Bearer ${student2Token}` },
    });
    const asgnList = (await asgnListRes.json()) as Array<{ id: string; title: string }>;
    const essayId = asgnList.find((a) => a.title === essayTitle)!.id;

    await fetch(`${API_BASE_URL}/sections/${sectionId}/assignments/${essayId}/submit-text`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${student2Token}`,
      },
      body: JSON.stringify({
        richTextContent: '# Student 2 Consensus Paper\nLeader completeness invariant.',
      }),
    });

    // File S3-Evidenced Deadline Extension Ticket (US-028)
    await page.getByTestId('student-tab-tickets').click();
    await expect(page.getByTestId('student-tickets-panel')).toBeVisible();
    const pdfEvidence = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
      'utf8',
    );
    await page.getByTestId('ticket-evidence-file-input').setInputFiles({
      name: 'medical-leave.pdf',
      mimeType: 'application/pdf',
      buffer: pdfEvidence,
    });
    await expect(page.getByTestId('ticket-evidence-uploaded')).toBeVisible({ timeout: 15_000 });
    await page
      .getByTestId('student-ticket-reason-input')
      .fill('Documented clinical appointment requiring 3-day extension.');
    await page.getByTestId('submit-student-ticket-btn').click();
    await expect(page.locator('[data-testid^="student-ticket-card-TKT-"]')).toBeVisible();

    // Post Contextual Q&A Question (US-030)
    await page.getByTestId('student-tab-forum').click();
    await page
      .getByTestId('forum-question-title-input')
      .fill('Question on PreVote Raft Extension');
    await page
      .getByTestId('forum-question-body-input')
      .fill('Does PreVote prevent disruptive term inflation from partitioned followers?');
    await page.getByTestId('forum-post-question-btn').click();
    await expect(page.getByTestId('contextual-forum-panel')).toContainText(
      'Question on PreVote Raft Extension',
    );

    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);

    // =========================================================================
    // PHASE 3: TEACHER GRADES INLINE + RUBRIC, DISPATCHES PEER REVIEW, REVIEWS TICKET & PROCTORING
    // =========================================================================
    await page.getByTestId('login-email-input').fill('teacher@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/teacher/);

    await page.goto(`/teacher/sections/${sectionId}`);
    await page.getByTestId('teacher-tab-assignments').click();

    // Dispatch Double-Blind Peer Review (US-027)
    await page.getByTestId(`dispatch-peer-reviews-btn-${essayTitle}`).click();

    // Open Split-Screen Inline Submission Grader -> Pin Annotation + Publish Rubric Grade (US-026)
    await page.getByTestId(`inspect-submissions-btn-${essayTitle}`).click();
    await expect(page.getByTestId('teacher-submissions-dialog')).toBeVisible();
    await page.getByTestId('open-inline-grader-btn-student1@lms.edu').click();
    await expect(page.getByTestId('split-screen-inline-grader')).toBeVisible();

    await page
      .getByTestId('annotation-comment-input')
      .fill('Excellent formal quorum intersection proof on line 1.');
    await page.getByTestId('annotation-add-pin-btn').click();
    await expect(page.getByTestId('grader-annotations-list')).toContainText(
      'Excellent formal quorum intersection proof',
    );

    await page.waitForTimeout(250);
    await page.screenshot({
      path: screenshotFilePath('13-teacher-inline-rubric-grader.png'),
      fullPage: true,
    });

    await page.getByTestId('publish-grade-submit-btn').click();
    await expect(page.getByTestId('teacher-submissions-dialog')).toContainText('GRADED');
    await page
      .getByTestId('teacher-submissions-dialog')
      .getByRole('button', { name: 'Close' })
      .click();
    await expect(page.getByTestId('teacher-submissions-dialog')).toBeHidden();

    // Approve Student Ticket (US-028)
    await page.getByTestId('teacher-tab-tickets').click();
    const approveBtn = page.locator('[data-testid^="ticket-approve-btn-TKT-"]').first();
    await expect(approveBtn).toBeVisible();
    await approveBtn.click();
    await expect(page.getByTestId('teacher-tickets-review-card')).toContainText('APPROVED');

    // Moderate Q&A Thread: Pin & Mark Resolved (US-030)
    await page.getByTestId('teacher-tab-forum').click();
    await page.locator('[data-testid^="forum-pin-btn-"]').first().click();
    await page.locator('[data-testid^="forum-resolve-btn-"]').first().click();
    await expect(page.locator('[data-testid^="thread-resolved-badge-"]').first()).toBeVisible();

    // Inspect Proctoring Forensics Report & S3 Webcam Snapshot (US-032)
    await page.getByTestId('teacher-tab-integrity').click();
    await expect(page.getByTestId('integrity-session-card-student1@lms.edu')).toBeVisible();
    await expect(page.getByTestId('integrity-snapshot-link').first()).toBeVisible();

    await page.waitForTimeout(250);
    await page.screenshot({
      path: screenshotFilePath('14-teacher-integrity-proctoring-dashboard.png'),
      fullPage: true,
    });

    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);

    // =========================================================================
    // PHASE 4: STUDENT 1 VERIFIES PUBLISHED ANNOTATIONS, SUBMITS PEER REVIEW & CHECKS TRANSCRIPT
    // =========================================================================
    await page.getByTestId('login-email-input').fill('student1@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/student\/dashboard/);

    await page.goto(`/student/sections/${sectionId}`);
    await page.getByTestId(`student-assignment-card-${essayTitle}`).click();
    await expect(page.getByTestId('student-published-grade-badge')).toContainText('100 / 100');
    await expect(page.getByTestId('student-published-annotations')).toContainText(
      'Excellent formal quorum intersection proof',
    );

    // Submit Double-Blind Peer Review for Student 2 (US-027)
    await page.getByTestId('student-tab-peer-review').click();
    const submitPrBtn = page.locator('[data-testid^="submit-peer-review-btn-"]').first();
    await expect(submitPrBtn).toBeVisible();
    await submitPrBtn.click();
    await expect(page.getByTestId('student-peer-review-panel')).toContainText('SUBMITTED');

    await page.waitForTimeout(250);
    await page.screenshot({
      path: screenshotFilePath('15-student-peer-review-and-appeals.png'),
      fullPage: true,
    });

    // Inspect Personal Gradebook Transcript (US-026)
    await page.getByTestId('student-tab-transcript').click();
    await expect(page.getByTestId('student-course-final-score')).toContainText('100%');

    await page.waitForTimeout(250);
    await page.screenshot({
      path: screenshotFilePath('16-student-proctored-quiz-and-transcript.png'),
      fullPage: true,
    });
  });
});
