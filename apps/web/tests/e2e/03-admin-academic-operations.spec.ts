import { expect, test } from '@playwright/test';
import {
  API_BASE_URL,
  generateFreshRfc6238Totp,
  screenshotFilePath,
  SHARED_SEED_PASSWORD,
  trackFinal2faSetupSecret,
} from './helpers/totp-util';
import { reset2faForPlaywrightOnboarding } from './helpers/db-e2e-setup';

async function prepareEscalatedTicketViaApi(): Promise<string> {
  // Login Teacher & Student 1 via API to create assignment + escalate a DEADLINE_EXTENSION ticket for Admin UI
  const tchLogin = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'teacher@lms.edu', password: SHARED_SEED_PASSWORD }),
  });
  const tchBody = (await tchLogin.json()) as { accessToken: string };

  const stuLogin = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student1@lms.edu', password: SHARED_SEED_PASSWORD }),
  });
  const stuBody = (await stuLogin.json()) as { accessToken: string };

  const sectionsRes = await fetch(`${API_BASE_URL}/sections`, {
    headers: { Authorization: `Bearer ${tchBody.accessToken}` },
  });
  const sections = (await sectionsRes.json()) as Array<{ sectionId: string; sectionCode: string }>;
  const sectionId =
    sections.find((s) => s.sectionCode === 'CS301-01')?.sectionId ??
    sections[0]?.sectionId ??
    '';

  const now = Date.now();
  const asgnRes = await fetch(`${API_BASE_URL}/sections/${sectionId}/assignments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tchBody.accessToken}`,
    },
    body: JSON.stringify({
      title: `Admin Ticket Escalation Assignment ${now.toString().slice(-4)}`,
      instructionsMarkdown: 'Target assignment for Admin escalated ticket override.',
      submissionMode: 'RICH_TEXT',
      availableFrom: new Date(now - 3600_000).toISOString(),
      dueDate: new Date(now + 3 * 86400_000).toISOString(),
      hardCutOffDate: new Date(now + 20 * 86400_000).toISOString(),
      isPublished: true,
    }),
  });
  const asgn = (await asgnRes.json()) as { id: string };

  const createTktRes = await fetch(`${API_BASE_URL}/sections/${sectionId}/tickets`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${stuBody.accessToken}`,
    },
    body: JSON.stringify({
      type: 'DEADLINE_EXTENSION',
      assignmentId: asgn.id,
      reasonMarkdown: 'Playwright E2E medical leave exceeding instructor limit.',
      requestedDueDate: new Date(now + 12 * 86400_000).toISOString(),
    }),
  });
  const ticket = (await createTktRes.json()) as { id: string; ticketCode: string };

  await fetch(`${API_BASE_URL}/sections/${sectionId}/tickets/${ticket.id}/review`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tchBody.accessToken}`,
    },
    body: JSON.stringify({
      status: 'ESCALATED_ADMIN',
      resolutionNote: 'Escalating 12-day extension to Admin.',
    }),
  });

  return ticket.ticketCode;
}

test.describe('US-007 & US-014..US-017: Admin Mandatory 2FA, Catalog, Bulk CSV, Enrollments & Tickets', () => {
  test.beforeAll(async () => {
    await reset2faForPlaywrightOnboarding('admin@lms.edu');
  });

  test('executes Admin 2FA onboarding, Analytics, Catalog provisioning, CSV cohort import, Enrollments & Ticket override', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const escalatedTicketCode = await prepareEscalatedTicketViaApi();

    const setupTracker = trackFinal2faSetupSecret(page);
    await page.goto('/login');
    await page.getByTestId('login-email-input').fill('admin@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();

    await page.waitForURL(/\/2fa\/(setup|verify)/);

    if (page.url().includes('/2fa/setup')) {
      const secret = await setupTracker.getSecret(page.getByTestId('totp-manual-secret'));
      const otp = await generateFreshRfc6238Totp(secret, 'admin@lms.edu');
      await page.getByTestId('totp-setup-code-input').fill(otp);
      await page.getByTestId('totp-enable-submit-btn').click();
      await expect(page.getByTestId('recovery-codes-modal')).toBeVisible();
      await page.getByTestId('continue-to-portal-btn').click();
    }

    // US-017: Institution Analytics Overview
    await page.waitForURL(/\/admin/);
    await expect(page.getByTestId('admin-analytics-overview')).toBeVisible();
    await expect(page.getByTestId('kpi-active-learners')).toBeVisible();
    await expect(page.getByTestId('kpi-attendance-rate')).toBeVisible();
    await expect(page.getByTestId('kpi-tickets-card')).toBeVisible();

    // US-014: Academic Catalog & Section Provisioning
    const suffix = Date.now().toString().slice(-4);
    const courseCode = `CS5${suffix}`;
    const sectionCode = `${courseCode}-01`;

    await page.goto('/admin/catalog');
    await expect(page.getByTestId('admin-catalog-panel')).toBeVisible();

    await page.getByTestId('open-create-course-btn').click();
    await expect(page.getByTestId('create-course-dialog')).toBeVisible();
    await page.getByTestId('course-code-input').fill(courseCode);
    await page.getByTestId('course-title-input').fill('Zero-Contact Distributed Engineering');
    await page.getByTestId('submit-create-course-btn').click();

    await page.getByTestId('open-create-section-btn').click();
    await expect(page.getByTestId('create-section-dialog')).toBeVisible();
    await page.getByTestId('section-course-select').selectOption({ label: `${courseCode} — Zero-Contact Distributed Engineering` });
    await page.getByTestId('section-code-input').fill(sectionCode);
    await page.getByTestId('section-capacity-input').fill('45');
    await page.getByTestId('submit-create-section-btn').click();

    await expect(page.getByTestId('create-section-dialog')).toBeHidden();
    await expect(page.getByTestId('create-section-dialog')).toBeHidden();
    await expect(page.getByTestId(`section-row-${sectionCode}`)).toBeVisible();

    await page.screenshot({
      path: screenshotFilePath('05-admin-catalog-sections.png'),
      fullPage: true,
    });

    // US-015: Bulk CSV Cohort Import (Dry-Run Error Preview + Commit + Search)
    await page.goto('/admin/users');
    await expect(page.getByTestId('admin-users-csv-panel')).toBeVisible();

    const csvStudentEmail = `pw.cohort.${suffix}@lms.edu`;
    const mixedCsv = [
      'email,fullName,institutionalCode,role,sectionCode',
      `${csvStudentEmail},Doan Minh Tuan,STU-PW-${suffix},STUDENT,CS301-01`,
      `broken-email-address,Invalid Row,STU-ERR-${suffix},STUDENT,CS301-01`,
    ].join('\n');

    await page.getByTestId('csv-content-textarea').fill(mixedCsv);
    await page.getByTestId('csv-dry-run-btn').click();
    await expect(page.getByTestId('csv-import-report')).toBeVisible();
    await expect(page.getByTestId('csv-validation-errors-table')).toBeVisible();

    const validCsv = [
      'email,fullName,institutionalCode,role,sectionCode',
      `${csvStudentEmail},Doan Minh Tuan,STU-PW-${suffix},STUDENT,CS301-01`,
    ].join('\n');
    await page.getByTestId('csv-content-textarea').fill(validCsv);
    await page.getByTestId('csv-commit-import-btn').click();

    await page.getByTestId('admin-user-search-input').fill(csvStudentEmail);
    await page.getByTestId('admin-user-search-btn').click();
    await expect(page.getByTestId(`admin-user-row-${csvStudentEmail}`)).toBeVisible();

    await page.screenshot({
      path: screenshotFilePath('06-admin-csv-cohort-import.png'),
      fullPage: true,
    });

    // US-016: Section Enrollments Drawer
    await page.goto('/admin/enrollments');
    await expect(page.getByTestId('admin-enrollments-panel')).toBeVisible();
    const sectionSelector = page.getByTestId('enrollment-section-selector');
    const optionValue = await sectionSelector
      .locator('option', { hasText: sectionCode })
      .first()
      .getAttribute('value');
    expect(optionValue).toBeTruthy();
    await sectionSelector.selectOption(optionValue!);
    await page.getByTestId('open-enrollment-drawer-btn').click();
    await expect(page.getByTestId('enrollment-assign-drawer')).toBeVisible();
    await page.getByTestId('enroll-checkbox-student1@lms.edu').check();
    await page.getByTestId('enroll-checkbox-student2@lms.edu').check();
    await page.getByTestId('submit-enrollments-btn').click();
    await expect(page.getByTestId('section-roster-counts')).toContainText('2 / 45');

    // US-017: Escalated Academic Ticket Override
    await page.goto('/admin/tickets');
    await expect(page.getByTestId('admin-tickets-panel')).toBeVisible();
    await expect(page.getByTestId(`admin-ticket-row-${escalatedTicketCode}`)).toBeVisible();
    await page.getByTestId(`adjudicate-ticket-${escalatedTicketCode}-btn`).click();
    await expect(page.getByTestId('admin-ticket-override-dialog')).toBeVisible();
    await page.getByTestId('confirm-ticket-override-btn').click();
    await expect(page.getByTestId(`admin-ticket-row-${escalatedTicketCode}`)).toContainText(
      'APPROVED',
    );
  });
});
