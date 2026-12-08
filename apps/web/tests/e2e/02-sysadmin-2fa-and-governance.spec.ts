import { expect, test } from '@playwright/test';
import {
  generateFreshRfc6238Totp,
  screenshotFilePath,
  SHARED_SEED_PASSWORD,
} from './helpers/totp-util';
import { reset2faForPlaywrightOnboarding } from './helpers/db-e2e-setup';

test.describe('US-007 & US-010..US-013: SysAdmin Mandatory 2FA Onboarding, Settings, Queues, Audit & Maintenance', () => {
  test.setTimeout(120_000);
  test.beforeAll(async () => {
    await reset2faForPlaywrightOnboarding('sysadmin@lms.edu');
  });

  test('completes SysAdmin TOTP 2FA onboarding, inspects infra/queues/audit diff, and tests maintenance banner', async ({
    browser,
    page,
  }) => {
    let lastSetupSecret = '';
    page.on('response', async (res) => {
      if (res.url().includes('/auth/2fa/setup') && res.ok()) {
        try {
          const body = (await res.json()) as { secret?: string };
          if (body.secret) lastSetupSecret = body.secret;
        } catch {}
      }
    });
    await page.goto('/login');
    await page.getByTestId('login-email-input').fill('sysadmin@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();

    await page.waitForURL(/\/2fa\/(setup|verify)/);

    if (page.url().includes('/2fa/setup')) {
      await expect(page.getByTestId('totp-qr-image')).toBeVisible();
      const secretEl = page.getByTestId('totp-manual-secret');
      await expect(secretEl).toBeVisible();

      await page.screenshot({
        path: screenshotFilePath('02-totp-2fa-setup.png'),
        fullPage: true,
      });

      await page.waitForLoadState('networkidle');
      const rawSecret = lastSetupSecret || (await secretEl.innerText()).trim();
      const otpCode = await generateFreshRfc6238Totp(rawSecret, 'sysadmin@lms.edu');

      await page.getByTestId('totp-setup-code-input').fill(otpCode);
      await page.getByTestId('totp-enable-submit-btn').click();

      const modal = page.getByTestId('recovery-codes-modal');
      await expect(modal).toBeVisible();
      await expect(page.getByTestId('recovery-code-item')).toHaveCount(10);

      await page.getByTestId('continue-to-portal-btn').click();
    }

    await page.waitForURL(/\/sysadmin/);
    await expect(page.getByTestId('sysadmin-infra-overview')).toBeVisible();
    await expect(page.getByTestId('badge-postgres-health')).toHaveText('Healthy');
    await expect(page.getByTestId('badge-redis-health')).toHaveText('Healthy');
    await expect(page.getByTestId('badge-minio-health')).toHaveText('Healthy');
    await expect(page.getByTestId('badge-gitea-health')).toHaveText('Healthy');
    await expect(page.getByTestId('minio-bucket-row-lms-curriculum')).toBeVisible();
    await expect(page.getByTestId('minio-bucket-row-lms-submissions')).toBeVisible();
    await expect(page.getByTestId('minio-bucket-row-lms-tickets')).toBeVisible();
    await expect(page.getByTestId('minio-bucket-row-lms-proctoring')).toBeVisible();

    await page.getByTestId('trigger-backup-btn').click();
    await expect(page.getByTestId('backup-result-banner')).toBeVisible();

    await page.screenshot({
      path: screenshotFilePath('03-sysadmin-infrastructure.png'),
      fullPage: true,
    });

    // US-010: Dynamic System Settings Editor
    await page.goto('/sysadmin/settings');
    await expect(page.getByTestId('sysadmin-settings-panel')).toBeVisible();
    await page.getByTestId('edit-setting-storage.maxUploadSizeMb-btn').click();
    await expect(page.getByTestId('edit-setting-dialog')).toBeVisible();
    await page.getByTestId('quick-max-upload-mb-input').fill('120');
    await page.getByTestId('save-setting-submit-btn').click();
    await expect(page.getByTestId('setting-value-storage.maxUploadSizeMb')).toContainText('120');

    // US-011: BullMQ 5-Queue Telemetry
    await page.goto('/sysadmin/queues');
    await expect(page.getByTestId('sysadmin-queues-panel')).toBeVisible();
    await expect(page.getByTestId('queue-card-gitea-autograde')).toBeVisible();
    await expect(page.getByTestId('queue-card-submission-integrity')).toBeVisible();
    await expect(page.getByTestId('queue-card-curriculum-unlock')).toBeVisible();
    await expect(page.getByTestId('queue-card-telemetry-rollup')).toBeVisible();
    await expect(page.getByTestId('queue-card-academic-workflows')).toBeVisible();

    // US-012: Immutable AuditLog Forensics Explorer + JSON Diff Side-Sheet
    await page.goto('/sysadmin/audit-logs');
    await expect(page.getByTestId('sysadmin-audit-explorer')).toBeVisible();
    await page.getByTestId('audit-filter-action-input').fill('SYSADMIN_SETTING_UPDATED');
    await page.getByTestId('audit-filter-submit-btn').click();
    await expect(
      page.getByTestId('audit-log-row-SYSADMIN_SETTING_UPDATED').first(),
    ).toBeVisible();

    await page.getByTestId('audit-inspect-diff-btn').first().click();
    await expect(page.getByTestId('audit-diff-sheet')).toBeVisible();
    await expect(page.getByTestId('audit-after-json')).toContainText('120');

    await page.screenshot({
      path: screenshotFilePath('04-sysadmin-audit-explorer.png'),
      fullPage: true,
    });

    // Close sheet by navigating to Maintenance Mode (US-013)
    await page.goto('/sysadmin/maintenance');
    await expect(page.getByTestId('sysadmin-maintenance-panel')).toBeVisible();

    const studentContext = await browser.newContext();
    const studentPage = await studentContext.newPage();

    try {
      // Sign in Student first while operational
      await studentPage.goto('/login');
      await studentPage.getByTestId('login-email-input').fill('student1@lms.edu');
      await studentPage.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
      await studentPage.getByTestId('login-submit-button').click();
      await studentPage.waitForURL(/\/student\/dashboard/);

      // Enable Maintenance Mode in SysAdmin UI
      await page.getByTestId('maintenance-toggle-switch').click();
      await page
        .getByTestId('maintenance-reason-input')
        .fill('Playwright E2E Maintenance Verification');
      await page.getByTestId('maintenance-save-btn').click();
      await expect(page.getByTestId('maintenance-current-badge')).toContainText('LOCKOUT ACTIVE');

      // Reload Student session -> redirected to /maintenance status screen!
      await studentPage.reload();
      await studentPage.waitForURL(/\/maintenance/);
      await expect(studentPage.getByTestId('maintenance-status-screen')).toBeVisible();
      await expect(studentPage.getByTestId('maintenance-reason-text')).toContainText(
        'Playwright E2E Maintenance Verification',
      );
    } finally {
      // Restore normal operations in SysAdmin UI
      const badgeText = await page.getByTestId('maintenance-current-badge').innerText();
      if (badgeText.includes('LOCKOUT ACTIVE')) {
        await page.getByTestId('maintenance-toggle-switch').click();
        await page.getByTestId('maintenance-save-btn').click();
        await expect(page.getByTestId('maintenance-current-badge')).toContainText('OPERATIONAL');
      }
      await studentContext.close();
    }
  });
});
