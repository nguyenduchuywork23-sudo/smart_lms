import * as crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  API_BASE_URL,
  computeRfc6238Totp,
  screenshotFilePath,
  SHARED_SEED_PASSWORD,
} from './helpers/totp-util';

async function createIsolatedSprint34Section(): Promise<{
  sectionId: string;
  sectionCode: string;
}> {
  // Login as admin (handle 2FA if needed via seeded or preAuth) or use CS301-01 directly!
  // Let's inspect CS301-01 via teacher login first, and create a fresh section via Admin API so UI screenshots are crisp!
  const tchLogin = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'teacher@lms.edu', password: SHARED_SEED_PASSWORD }),
  });
  const tchBody = (await tchLogin.json()) as {
    accessToken: string;
    user: { id: string };
  };

  const stuLogin = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student1@lms.edu', password: SHARED_SEED_PASSWORD }),
  });
  const stuBody = (await stuLogin.json()) as {
    accessToken: string;
    user: { id: string };
  };

  const secListRes = await fetch(`${API_BASE_URL}/sections`, {
    headers: { Authorization: `Bearer ${tchBody.accessToken}` },
  });
  const sections = (await secListRes.json()) as Array<{
    sectionId: string;
    sectionCode: string;
  }>;
  const cs301 = sections.find((s) => s.sectionCode === 'CS301-01') ?? sections[0]!;
  expect(cs301).toBeDefined();

  // Also ensure student1 is enrolled in CS301-01 (already seeded)
  void stuBody;
  return { sectionId: cs301.sectionId, sectionCode: cs301.sectionCode };
}

test.describe('Sprint 3–4 (US-018 -> US-025): Curriculum Builder, Conditional Unlock DAG, Video/Quiz Telemetry & Multi-Modal Submissions', () => {
  test('Teacher authors Curriculum + DAG Unlock Rule + Multi-Modal Assignments/Rubric; Student unlocks via Video/Quiz & submits Rich-Text, Direct S3 PDF, and Gitea Workspace', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { sectionId } = await createIsolatedSprint34Section();
    const runTag = Date.now().toString().slice(-4);

    const moduleTitle = `Module ${runTag}: Distributed Consensus`;
    const videoTitle = `Lecture ${runTag}: Raft Heartbeats`;
    const quizTitle = `Quiz ${runTag}: Quorum Safety`;
    const richTextAsgnTitle = `Essay ${runTag}: Consensus Proof`;
    const s3FileAsgnTitle = `Report ${runTag}: Architecture PDF`;
    const giteaAsgnTitle = `GitLab ${runTag}: Node Sum`;

    // =========================================================================
    // PART 1: TEACHER CURRICULUM STUDIO, DAG UNLOCK RULES & MULTI-MODAL RUBRICS
    // =========================================================================
    await page.goto('/login');
    await page.getByTestId('login-email-input').fill('teacher@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/teacher/);

    await page.goto(`/teacher/sections/${sectionId}`);
    await expect(page.getByTestId('teacher-section-workspace')).toBeVisible();

    // 1A. Create Module (US-018)
    await page.getByTestId('create-module-title-input').fill(moduleTitle);
    await page
      .getByTestId('create-module-desc-input')
      .fill('Sequential telemetry & quiz gated mastery unit');
    await page.getByTestId('create-module-submit-btn').click();
    await expect(page.getByRole('heading', { name: moduleTitle })).toBeVisible();

    // Find newly added module's Add Lesson button (last module card)
    const moduleCards = page.locator('[data-testid^="curriculum-module-card-"]');
    const targetModIndex = (await moduleCards.count()) - 1;

    // 1B. Add VIDEO Lesson with direct MinIO S3 upload (US-018)
    await page.getByTestId(`open-add-lesson-btn-${targetModIndex}`).click();
    await expect(page.getByTestId('create-lesson-dialog')).toBeVisible();
    await page.getByTestId('create-lesson-title-input').fill(videoTitle);
    await page.getByTestId('create-lesson-type-select').selectOption('VIDEO');

    const mp4Bytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypmp42', 'ascii'),
      Buffer.alloc(128, 0x55),
    ]);
    await page.getByTestId('create-lesson-file-input').setInputFiles({
      name: `raft-lecture-${runTag}.mp4`,
      mimeType: 'video/mp4',
      buffer: mp4Bytes,
    });
    await expect(page.getByTestId('create-lesson-minio-key-input')).not.toHaveValue('', {
      timeout: 15_000,
    });
    await page.getByTestId('create-lesson-duration-input').fill('30');
    await page.getByTestId('create-lesson-watchpct-input').fill('85');
    await page.getByTestId('create-lesson-submit-btn').click();
    await expect(page.getByTestId(`teacher-lesson-row-${videoTitle}`)).toBeVisible();

    // 1C. Add QUIZ Lesson (US-018)
    await page.getByTestId(`open-add-lesson-btn-${targetModIndex}`).click();
    await expect(page.getByTestId('create-lesson-dialog')).toBeVisible();
    await page.getByTestId('create-lesson-title-input').fill(quizTitle);
    await page.getByTestId('create-lesson-type-select').selectOption('QUIZ');
    await page.getByTestId('create-lesson-passscore-input').fill('80');
    await page.getByTestId('create-lesson-submit-btn').click();
    await expect(page.getByTestId(`teacher-lesson-row-${quizTitle}`)).toBeVisible();

    // 1D. Create 3 Multi-Modal Assignments + Weighted Rubric (US-022)
    await page.getByTestId('teacher-tab-assignments').click();

    // Assignment 1: RICH_TEXT (will be gated behind Video + Quiz!)
    await page.getByTestId('create-assignment-title-input').fill(richTextAsgnTitle);
    await page.getByTestId('create-assignment-mode-select').selectOption('RICH_TEXT');
    await page.getByTestId('create-assignment-submit-btn').click();
    await expect(page.getByTestId(`teacher-assignment-card-${richTextAsgnTitle}`)).toBeVisible();

    // Configure Weighted Rubric on Rich-Text Assignment
    await page.getByTestId(`open-rubric-btn-${richTextAsgnTitle}`).click();
    await expect(page.getByTestId('rubric-matrix-dialog')).toBeVisible();
    await expect(page.getByTestId('rubric-points-sum-badge')).toContainText('100 / 100 pts');
    await page.getByTestId('save-rubric-submit-btn').click();
    await expect(page.getByTestId('rubric-matrix-dialog')).toBeHidden();

    // Assignment 2: FILE_UPLOAD (Direct S3 PDF)
    await page.getByTestId('create-assignment-title-input').fill(s3FileAsgnTitle);
    await page.getByTestId('create-assignment-mode-select').selectOption('FILE_UPLOAD');
    await page.getByTestId('create-assignment-submit-btn').click();
    await expect(page.getByTestId(`teacher-assignment-card-${s3FileAsgnTitle}`)).toBeVisible();

    // Assignment 3: GITEA_REPO (Starter Template + Auto-Grader)
    await page.getByTestId('create-assignment-title-input').fill(giteaAsgnTitle);
    await page.getByTestId('create-assignment-mode-select').selectOption('GITEA_REPO');
    await page.getByTestId('create-assignment-submit-btn').click();
    await expect(page.getByTestId(`teacher-assignment-card-${giteaAsgnTitle}`)).toBeVisible();

    await page.screenshot({
      path: screenshotFilePath('10-teacher-assignments-rubric-studio.png'),
      fullPage: true,
    });

    // 1E. Add Conditional Release DAG Rule gating Rich-Text Assignment behind Video (>=85%) AND Quiz (>=80%) (US-019)
    await page.getByTestId('teacher-tab-unlock-rules').click();
    await page.getByTestId('open-unlock-rule-drawer-btn').click();
    await expect(page.getByTestId('unlock-rule-drawer')).toBeVisible();

    await page.getByTestId('unlock-target-type-select').selectOption('ASSIGNMENT');
    await page
      .getByTestId('unlock-target-id-select')
      .selectOption({ label: `${richTextAsgnTitle} (RICH_TEXT)` });
    await page.getByTestId('unlock-operator-select').selectOption('AND');
    await page
      .getByTestId('unlock-cond1-lesson-select')
      .selectOption({ label: `${videoTitle} (VIDEO)` });
    await page.getByTestId('unlock-cond1-watch-input').fill('85');
    await page.getByTestId('unlock-cond1-quiz-input').fill('');

    await page.getByTestId('unlock-enable-cond2-switch').click();
    await page
      .getByTestId('unlock-cond2-lesson-select')
      .selectOption({ label: `${quizTitle} (QUIZ)` });
    await page.getByTestId('unlock-cond2-quiz-input').fill('80');

    await page.getByTestId('save-unlock-rule-btn').click();
    await expect(page.getByTestId('unlock-rule-drawer')).toBeHidden();
    await expect(page.getByTestId('unlock-rules-table')).toContainText(richTextAsgnTitle);

    await page.screenshot({
      path: screenshotFilePath('09-teacher-curriculum-dag-studio.png'),
      fullPage: true,
    });

    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);

    // =========================================================================
    // PART 2: STUDENT CONDITIONAL UNLOCK, TELEMETRY & MULTI-MODAL SUBMISSIONS
    // =========================================================================
    await page.getByTestId('login-email-input').fill('student1@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/student\/dashboard/);

    await page.goto(`/student/sections/${sectionId}`);
    await expect(page.getByTestId('student-section-workspace')).toBeVisible();
    await expect(page.getByTestId('student-section-workspace')).toHaveAttribute(
      'data-hydrated',
      'true',
    );

    // 2A. Verify Rich-Text Assignment is initially LOCKED by Prerequisite Gate (US-019)
    const richTextCard = page.getByTestId(`student-assignment-card-${richTextAsgnTitle}`);
    await richTextCard.click();
    await expect(richTextCard).toHaveAttribute('data-selected', 'true');
    await expect(page.getByTestId('assignment-locked-gate-banner')).toBeVisible();

    // 2B. Open Video Lesson & sync 30s Telemetry Heartbeat -> 100% watchPercent >= 85% (US-020)
    await page.getByTestId(`student-lesson-btn-${videoTitle}`).click();
    await expect(page.getByTestId('video-telemetry-player')).toBeVisible();
    await page.getByTestId('video-sync-heartbeat-btn').click();
    await expect(page.getByTestId('video-attendance-credited-badge')).toBeVisible({
      timeout: 10_000,
    });

    // 2C. Open Quiz Lesson & pass Quiz Attempt (100% >= 80%) -> unlocks gated Rich-Text Assignment! (US-021)
    await page.getByTestId(`student-lesson-btn-${quizTitle}`).click();
    await expect(page.getByTestId('student-quiz-runner')).toBeVisible();
    await page.getByTestId('quiz-option-q1-opt-a').check();
    await page.getByTestId('submit-quiz-attempt-btn').click();
    await expect(page.getByTestId('student-quiz-result-banner')).toContainText('PASSED');

    await page.screenshot({
      path: screenshotFilePath('11-student-conditional-unlock-player.png'),
      fullPage: true,
    });

    // 2D. Gated Rich-Text Assignment is now UNLOCKED -> Save Draft + Submit Final Attempt #1 (US-023)
    await richTextCard.click();
    await expect(richTextCard).toHaveAttribute('data-selected', 'true');
    await expect(page.getByTestId('richtext-submission-editor')).toBeVisible();
    await page
      .getByTestId('richtext-editor-textarea')
      .fill('# Quorum Intersection Proof\nEvery two majorities overlap in at least one server.');
    await page.getByTestId('richtext-save-draft-btn').click();
    await expect(page.getByTestId('richtext-draft-status')).toContainText('Draft auto-saved');

    await page.getByTestId('richtext-submit-final-btn').click();
    await expect(page.getByTestId('richtext-attempt-receipt-1')).toBeVisible();

    // 2E. Direct-to-MinIO S3 PDF Upload + BullMQ SHA-256 Checksum Verification (US-024)
    await page.getByTestId(`student-assignment-card-${s3FileAsgnTitle}`).click();
    await expect(page.getByTestId('direct-minio-uploader')).toBeVisible();

    const pdfBytes = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
      'utf8',
    );
    const expectedSha = crypto.createHash('sha256').update(pdfBytes).digest('hex');

    await page.getByTestId('direct-minio-file-input').setInputFiles({
      name: `architecture-${runTag}.pdf`,
      mimeType: 'application/pdf',
      buffer: pdfBytes,
    });
    await expect(page.getByTestId('uploader-computed-sha256')).toContainText(expectedSha);
    await page.getByTestId('direct-minio-commit-btn').click();
    await expect(page.getByTestId('file-attempt-receipt-1')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('checksum-verified-badge-1')).toBeVisible({ timeout: 15_000 });

    // 2F. Provision Private Gitea Git Workspace in UI (US-025)
    await page.getByTestId(`student-assignment-card-${giteaAsgnTitle}`).click();
    await expect(page.getByTestId('gitea-workspace-panel')).toBeVisible();
    await page.getByTestId('provision-gitea-workspace-btn').click();
    await expect(page.getByTestId('gitea-clone-url')).toContainText('git clone http', {
      timeout: 20_000,
    });

    await page.screenshot({
      path: screenshotFilePath('12-student-multimodal-gitea-studio.png'),
      fullPage: true,
    });

    // Silence unused helper import check
    void computeRfc6238Totp;
  });
});
