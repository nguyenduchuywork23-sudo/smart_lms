import { expect, test } from '@playwright/test';
import {
  API_BASE_URL,
  screenshotFilePath,
  SHARED_SEED_PASSWORD,
} from './helpers/totp-util';

async function getSectionAndStudent2SubmissionIds(): Promise<{
  sectionId: string;
  student2SubmissionId: string;
}> {
  const tchLogin = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'teacher@lms.edu', password: SHARED_SEED_PASSWORD }),
  });
  const tch = (await tchLogin.json()) as { accessToken: string };

  const secRes = await fetch(`${API_BASE_URL}/sections`, {
    headers: { Authorization: `Bearer ${tch.accessToken}` },
  });
  const sections = (await secRes.json()) as Array<{ sectionId: string; sectionCode: string }>;
  const cs301 = sections.find((s) => s.sectionCode === 'CS301-01') ?? sections[0]!;

  // Create an assignment as Teacher & ensure Student 2 has a submission via ticket/assignment list
  const now = Date.now();
  const createAsgn = await fetch(`${API_BASE_URL}/sections/${cs301.sectionId}/assignments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tch.accessToken}`,
    },
    body: JSON.stringify({
      title: `Playwright Anti-IDOR Assignment ${now.toString().slice(-4)}`,
      instructionsMarkdown: 'Verify Student-to-Student anti-IDOR boundary.',
      submissionMode: 'RICH_TEXT',
      availableFrom: new Date(now - 3600_000).toISOString(),
      dueDate: new Date(now + 86400_000).toISOString(),
      hardCutOffDate: new Date(now + 172800_000).toISOString(),
      isPublished: true,
    }),
  });
  const asgn = (await createAsgn.json()) as { id: string };

  // Student 2 files an extension ticket and Teacher approves or Admin overrides so a Submission row exists,
  // OR check existing submissions in CS301-01 from Supertest
  const asgnListRes = await fetch(`${API_BASE_URL}/sections/${cs301.sectionId}/assignments`, {
    headers: { Authorization: `Bearer ${tch.accessToken}` },
  });
  const allAssignments = (await asgnListRes.json()) as Array<{ id: string }>;

  const stu2Login = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student2@lms.edu', password: SHARED_SEED_PASSWORD }),
  });
  const stu2 = (await stu2Login.json()) as { accessToken: string; user: { id: string } };

  for (const candidate of allAssignments) {
    const subsRes = await fetch(
      `${API_BASE_URL}/sections/${cs301.sectionId}/assignments/${candidate.id}/submissions`,
      { headers: { Authorization: `Bearer ${tch.accessToken}` } },
    );
    const subs = (await subsRes.json()) as Array<{ id: string; studentId: string }>;
    const found = subs.find((s) => s.studentId === stu2.user.id);
    if (found) {
      return { sectionId: cs301.sectionId, student2SubmissionId: found.id };
    }
  }

  // Fallback: create ticket for Student 2 and approve as Teacher to materialize Student 2's Submission row
  const tktRes = await fetch(`${API_BASE_URL}/sections/${cs301.sectionId}/tickets`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${stu2.accessToken}`,
    },
    body: JSON.stringify({
      type: 'DEADLINE_EXTENSION',
      assignmentId: asgn.id,
      reasonMarkdown: 'Extension for Student 2 submission row.',
      requestedDueDate: new Date(now + 2 * 86400_000).toISOString(),
    }),
  });
  const tkt = (await tktRes.json()) as { id: string };

  await fetch(`${API_BASE_URL}/sections/${cs301.sectionId}/tickets/${tkt.id}/review`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tch.accessToken}`,
    },
    body: JSON.stringify({
      status: 'APPROVED',
      resolutionNote: 'Approved within instructor limit.',
    }),
  });

  const subsResAfter = await fetch(
    `${API_BASE_URL}/sections/${cs301.sectionId}/assignments/${asgn.id}/submissions`,
    { headers: { Authorization: `Bearer ${tch.accessToken}` } },
  );
  const subsAfter = (await subsResAfter.json()) as Array<{ id: string; studentId: string }>;
  const stu2Sub = subsAfter.find((s) => s.studentId === stu2.user.id)!;

  return { sectionId: cs301.sectionId, student2SubmissionId: stu2Sub.id };
}

test.describe('US-002, US-004, US-005, US-006, US-008 & US-009: Teacher/Student Portals, Role Isolation, IDOR & Sessions', () => {
  test('verifies Teacher studio, Student portal, cross-role redirect, URL UUID tamper 403 UI, and remote session revocation', async ({
    browser,
    page,
  }) => {
    const { sectionId, student2SubmissionId } = await getSectionAndStudent2SubmissionIds();

    // 1. Teacher Portal Shell & Studio (US-002, US-004)
    await page.goto('/login');
    await page.getByTestId('login-email-input').fill('teacher@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();

    await page.waitForURL(/\/teacher/);
    await expect(page.getByTestId('sidebar-nav-teacher')).toBeVisible();
    await expect(page.getByTestId('portal-role-badge')).toHaveText('TEACHER');
    await expect(page.getByTestId('enrolled-section-card-CS301-01')).toBeVisible();

    await page.screenshot({
      path: screenshotFilePath('07-teacher-studio-workspace.png'),
      fullPage: true,
    });

    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);

    // 2. Student Portal Shell (Context A) & Cross-Role Middleware Isolation (US-004)
    await page.getByTestId('login-email-input').fill('student1@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();

    await page.waitForURL(/\/student\/dashboard/);
    await expect(page.getByTestId('sidebar-nav-student')).toBeVisible();
    await expect(page.getByTestId('portal-role-badge')).toHaveText('STUDENT');
    await expect(page.getByTestId('enrolled-section-card-CS301-01')).toBeVisible();

    await page.screenshot({
      path: screenshotFilePath('08-student-learner-workspace.png'),
      fullPage: true,
    });

    // Cross-role attempt -> redirected to /student/dashboard with 403 banner/toast
    await page.goto('/sysadmin/settings');
    await page.waitForURL(/\/student\/dashboard/);
    await expect(page.getByTestId('cross-role-403-banner')).toBeVisible();

    // 3. Anti-IDOR URL UUID Tamper: Student 1 targets Student 2's submission UUID (US-009)
    await page.goto(`/student/sections/${sectionId}/submissions/${student2SubmissionId}`);
    await expect(page.getByTestId('access-denied-boundary')).toBeVisible();
    await expect(page.getByTestId('access-denied-code')).toHaveText(
      'HORIZONTAL_IDOR_OWNERSHIP_DENIED',
    );

    // 4. OAuth2 Badges & Remote Device Session Revocation across 2 Browser Contexts (US-006, US-008)
    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();

    try {
      await pageB.goto('/login');
      await pageB.getByTestId('login-email-input').fill('student1@lms.edu');
      await pageB.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
      await pageB.getByTestId('login-submit-button').click();
      await pageB.waitForURL(/\/student\/dashboard/);

      // Inspect Context A security settings -> revoke remote sessions
      await page.goto('/student/security');
      await expect(page.getByTestId('oauth-linked-accounts-card')).toBeVisible();
      await expect(page.getByTestId('active-device-sessions-card')).toBeVisible();

      const remoteRevokeButtons = page.getByTestId('revoke-remote-session-btn');
      let remaining = await remoteRevokeButtons.count();
      expect(remaining).toBeGreaterThanOrEqual(1);
      while (remaining > 0) {
        await remoteRevokeButtons.first().click();
        await expect(remoteRevokeButtons).toHaveCount(remaining - 1);
        remaining = await remoteRevokeButtons.count();
      }

      // Reload Context B -> its revoked session causes API 401 -> redirects to /login!
      await pageB.reload();
      await pageB.waitForURL(/\/login/);
    } finally {
      await contextB.close();
    }

    // 5. Auth Lifecycle Logout (US-005)
    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);
    await page.goto('/student/dashboard');
    await page.waitForURL(/\/login/);
  });
});
