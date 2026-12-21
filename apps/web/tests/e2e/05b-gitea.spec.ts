import { expect, test } from '@playwright/test';
import { screenshotFilePath, SHARED_SEED_PASSWORD } from './helpers/totp-util';
import { ensureStudentEnrolledInSection, resolveSeedSectionId } from './helpers/db-e2e-setup';

test.describe('US-025 (BLOCKED-BY-US-025): Gitea Assignment & Workspace Provisioning', () => {
  test('Teacher creates GITEA_REPO assignment and Student provisions private Gitea workspace', async ({
    page,
  }) => {
    const runTag = String(Date.now()).slice(-4);
    const giteaAsgnTitle = `GitLab ${runTag}: Node Sum`;
    const sectionId = await resolveSeedSectionId('CS301-01');
    await ensureStudentEnrolledInSection('student1@lms.edu', sectionId);

    // 1. Teacher creates GITEA_REPO assignment
    await page.goto('/login');
    await page.getByTestId('login-email-input').fill('teacher@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/teacher/);

    await page.goto(`/teacher/sections/${sectionId}`);
    await page.getByTestId('teacher-tab-assignments').click();
    await page.getByTestId('create-assignment-title-input').fill(giteaAsgnTitle);
    await page.getByTestId('create-assignment-mode-select').selectOption('GITEA_REPO');
    await page.getByTestId('create-assignment-submit-btn').click();
    await expect(page.getByTestId(`teacher-assignment-card-${giteaAsgnTitle}`)).toBeVisible();

    // 2. Student provisions Gitea workspace
    await page.getByTestId('portal-logout-btn').click();
    await page.waitForURL(/\/login/);

    await page.getByTestId('login-email-input').fill('student1@lms.edu');
    await page.getByTestId('login-password-input').fill(SHARED_SEED_PASSWORD);
    await page.getByTestId('login-submit-button').click();
    await page.waitForURL(/\/student/);

    await page.goto(`/student/sections/${sectionId}`);
    await page.getByTestId('student-tab-learning').click();
    await page.getByTestId(`student-assignment-card-${giteaAsgnTitle}`).click();
    await expect(page.getByTestId('gitea-workspace-panel')).toBeVisible();
    await page.getByTestId('provision-gitea-workspace-btn').click();
    await expect(page.getByTestId('gitea-clone-url')).toContainText('git clone http', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('gitea-username-badge')).toBeVisible();
    await page.getByTestId('generate-gitea-http-token-btn').click();
    await expect(page.getByTestId('gitea-http-token-banner')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('gitea-http-token-value')).not.toBeEmpty();

    await page.screenshot({
      path: screenshotFilePath('12-student-multimodal-gitea-studio.png'),
      fullPage: true,
    });
  });
});
