import { expect, test } from '@playwright/test';
import { screenshotFilePath } from './helpers/totp-util';

test.describe('US-001 & US-003: Infrastructure Smoke, Login SSO Shell & Swagger UI', () => {
  test('renders unified Login & OAuth2 SSO portal with zero 502/503 errors and serves Swagger UI', async ({
    page,
  }) => {
    const gatewayErrors: string[] = [];
    page.on('response', (res) => {
      if (res.status() === 502 || res.status() === 503) {
        gatewayErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: /Sign in to Smart LMS/i })).toBeVisible();
    await expect(page.getByTestId('login-email-input')).toBeVisible();
    await expect(page.getByTestId('login-password-input')).toBeVisible();
    await expect(page.getByTestId('oauth-google-btn')).toBeVisible();
    await expect(page.getByTestId('oauth-gitea-btn')).toBeVisible();
    await expect(page.getByTestId('oauth-oidc-btn')).toBeVisible();
    expect(gatewayErrors).toEqual([]);

    await page.screenshot({
      path: screenshotFilePath('01-login-portal.png'),
      fullPage: true,
    });

    // US-003: Verify Swagger UI loads OpenAPI 3.0 title & version
    const apiDocsBase = (process.env.PLAYWRIGHT_API_URL ?? 'http://localhost:4000/api/v1').replace(
      /\/api\/v1$/,
      '',
    );
    await page.goto(`${apiDocsBase}/api/docs`);
    await expect(page.locator('.swagger-ui').first()).toBeVisible();
    await expect(
      page.getByRole('heading', { name: /Smart LMS Zero-Contact Asynchronous API/i }),
    ).toBeVisible();
  });
});
