import * as crypto from 'crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_REFRESH_COOKIE_NAME,
  AuthChallenge,
  GlobalRole,
  OAuthProvider,
  UserStatus,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { sha256Hex } from '../src/common';
import {
  OAuthProviderClientService,
  type VerifiedOAuthProfile,
} from '../src/modules/auth/oauth-linking.service';
import {
  createE2eTestApp,
  type E2eContext,
  extractCookieValue,
  loginPrivilegedWith2fa,
  loginStandardUser,
  resetUserTotpToUnenrolled,
  SEEDED_PASSWORD,
} from './e2e-test.helper';

describe('EPIC 2 — JWT Refresh Reuse Detection, OAuth2 2FA Gate, Mandatory TOTP & Device Sessions (US-005..US-008)', () => {
  let ctx: E2eContext;
  let mockedOAuthProfile: VerifiedOAuthProfile = {
    providerAccountId: 'google-sub-admin-001',
    email: 'admin@lms.edu',
    emailVerified: true,
    fullName: 'Institutional Admin',
    accessToken: 'google-mock-at-token',
  };

  beforeAll(async () => {
    ctx = await createE2eTestApp((builder) =>
      builder.overrideProvider(OAuthProviderClientService).useValue({
        exchangeCodeForProfile: async (): Promise<VerifiedOAuthProfile> => mockedOAuthProfile,
      }),
    );
    await resetUserTotpToUnenrolled(ctx.prisma, 'sysadmin@lms.edu');
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
  });

  afterAll(async () => {
    await resetUserTotpToUnenrolled(ctx.prisma, 'sysadmin@lms.edu');
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
    await ctx.app.close();
  });

  describe('US-005 — Rotating HttpOnly Refresh Token & Token Family Reuse Detection', () => {
    it('rotates Token_A -> Token_B cleanly and revokes entire token family when Token_A is replayed', async () => {
      const loginRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'student1@lms.edu', password: SEEDED_PASSWORD })
        .expect(200);

      const rawCookiesA = loginRes.headers['set-cookie'];
      const tokenA = extractCookieValue(rawCookiesA, AUTH_REFRESH_COOKIE_NAME);
      const accessA = extractCookieValue(rawCookiesA, AUTH_ACCESS_COOKIE_NAME);
      expect(tokenA).toBeTruthy();
      expect(accessA).toBeTruthy();

      const [sessionIdA, secretA] = (tokenA ?? '').split('.');
      const dbSessionA = await ctx.prisma.refreshTokenSession.findUniqueOrThrow({
        where: { id: sessionIdA },
      });
      // Only SHA-256 hash is stored in PostgreSQL
      expect(dbSessionA.tokenHash).toBe(sha256Hex(secretA ?? ''));

      // 1. Rotate Token_A -> Token_B
      const refreshResB = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set('Cookie', `${AUTH_REFRESH_COOKIE_NAME}=${tokenA}`)
        .send({})
        .expect(200);

      const tokenB = extractCookieValue(
        refreshResB.headers['set-cookie'],
        AUTH_REFRESH_COOKIE_NAME,
      );
      expect(tokenB).toBeTruthy();
      expect(tokenB).not.toBe(tokenA);

      const rotatedA = await ctx.prisma.refreshTokenSession.findUniqueOrThrow({
        where: { id: sessionIdA },
      });
      expect(rotatedA.revokedAt).not.toBeNull();

      // 2. Attacker replays already-rotated Token_A -> triggers Token Family Reuse Detection!
      const replayRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set('Cookie', `${AUTH_REFRESH_COOKIE_NAME}=${tokenA}`)
        .send({})
        .expect(401);

      expect(replayRes.body.errorCode).toBe('AUTH_REFRESH_TOKEN_REUSE_DETECTED');

      // 3. Legitimate Token_B in the same family MUST now immediately fail refresh with 401
      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set('Cookie', `${AUTH_REFRESH_COOKIE_NAME}=${tokenB}`)
        .send({})
        .expect(401);

      // 4. Verify HIGH_SEVERITY AuditLog entry exists
      const reuseLog = await ctx.prisma.auditLog.findFirst({
        where: {
          action: 'AUTH_REFRESH_TOKEN_REUSE_DETECTED',
          targetId: dbSessionA.tokenFamilyId,
        },
      });
      expect(reuseLog).not.toBeNull();
    });

    it('revokes session and blacklists active JTI on POST /api/v1/auth/logout', async () => {
      const session = await loginStandardUser(ctx.app, 'student2@lms.edu');

      await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .set('Cookie', session.cookieHeader)
        .send({})
        .expect(200);

      // Blacklisted JTI must be rejected immediately
      const afterLogout = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .expect(401);
      expect(afterLogout.body.errorCode).toBe('TOKEN_REVOKED');
    });
  });

  describe('US-006 — OAuth2 Institutional SSO Account Linking & Mandatory 2FA Gate', () => {
    it('enforces 2FA challenge on ADMIN Google OAuth2 callback and blocks /admin/* prior to 2FA', async () => {
      mockedOAuthProfile = {
        providerAccountId: `google-admin-${crypto.randomUUID().slice(0, 8)}`,
        email: 'admin@lms.edu',
        emailVerified: true,
        fullName: 'Institutional Admin',
        accessToken: 'mock-google-token',
      };

      const startRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/oauth/google?mode=json')
        .expect(200);
      expect(startRes.body.authorizationUrl).toContain('accounts.google.com');
      const oauthCookies = startRes.headers['set-cookie'] ?? [];

      // Fail-closed regression: missing state cookie MUST return 401
      await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/auth/oauth/google/callback?code=mock-auth-code&state=${startRes.body.state}&format=json`,
        )
        .expect(401);

      const cbRes = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/auth/oauth/google/callback?code=mock-auth-code&state=${startRes.body.state}&format=json`,
        )
        .set('Cookie', oauthCookies)
        .expect(200);

      // Replay regression: reusing the same single-use state MUST fail with 401
      await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/auth/oauth/google/callback?code=mock-auth-code&state=${startRes.body.state}&format=json`,
        )
        .set('Cookie', oauthCookies)
        .expect(401);

      const cbBody = cbRes.body as ApiSchemas['AuthTokenResponseDto'];
      expect([
        AuthChallenge.TFA_SETUP_REQUIRED,
        AuthChallenge.TFA_VERIFY_REQUIRED,
      ]).toContain(cbBody.challenge);
      expect(cbBody.user.tfaVerified).toBe(false);

      // Attempting to access /api/v1/admin/terms with pre-2FA OAuth token MUST fail with 403
      const blockedAdminRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/admin/terms')
        .set('Authorization', `Bearer ${cbBody.accessToken}`)
        .expect(403);
      expect(blockedAdminRes.body.errorCode).toBe('TOTP_2FA_VERIFICATION_REQUIRED');
    });

    it('blocks unlinking the sole authentication factor when passwordHash is null (400 CANNOT_UNLINK_LAST_AUTH_FACTOR)', async () => {
      const ssoOnlyEmail = `sso.only.${crypto.randomUUID().slice(0, 6)}@lms.edu`;
      const ssoUser = await ctx.prisma.user.create({
        data: {
          email: ssoOnlyEmail,
          passwordHash: null,
          fullName: 'SSO Only Teacher',
          institutionalCode: `TCH-SSO-${crypto.randomUUID().slice(0, 5)}`,
          role: GlobalRole.TEACHER,
          status: UserStatus.ACTIVE,
        },
      });

      mockedOAuthProfile = {
        providerAccountId: `google-sso-${ssoUser.id}`,
        email: ssoOnlyEmail,
        emailVerified: true,
        fullName: ssoUser.fullName,
        accessToken: 'sso-token',
      };

      const ssoStartRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/oauth/google?mode=json')
        .expect(200);
      const ssoCookies = ssoStartRes.headers['set-cookie'] ?? [];

      const cbRes = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/auth/oauth/google/callback?code=sso-code&state=${ssoStartRes.body.state}&format=json`,
        )
        .set('Cookie', ssoCookies)
        .expect(200);

      const unlinkRes = await request(ctx.app.getHttpServer())
        .delete('/api/v1/auth/oauth/google/unlink')
        .set('Authorization', `Bearer ${cbRes.body.accessToken}`)
        .expect(400);

      expect(unlinkRes.body.errorCode).toBe('CANNOT_UNLINK_LAST_AUTH_FACTOR');

      await ctx.prisma.user.update({
        where: { id: ssoUser.id },
        data: { status: UserStatus.LOCKED },
      });
    });

    it('supports authenticated cookie-based cross-email Google account linking, enforces session mismatch + concurrent GETDEL single-use + mandatory TOTP', async () => {
      // 1. Unauthenticated intent=link -> 401
      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/oauth/google?mode=json&intent=link')
        .expect(401);

      // 2. Pre-2FA ADMIN session cannot initiate intent=link -> 403
      const preAuthAdmin = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'admin@lms.edu', password: SEEDED_PASSWORD })
        .expect(200);
      const preAuthAccess = extractCookieValue(
        preAuthAdmin.headers['set-cookie'],
        AUTH_ACCESS_COOKIE_NAME,
      );
      expect(preAuthAccess).toBeTruthy();
      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/oauth/google?mode=json&intent=link')
        .set('Cookie', `${AUTH_ACCESS_COOKIE_NAME}=${preAuthAccess}`)
        .expect(403);

      // 3. Complete full TOTP 2FA login for ADMIN using browser cookie only (no Bearer header!)
      const linkAdminEmail = `admin.link.${crypto.randomUUID().slice(0, 6)}@lms.edu`;
      const adminSession = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
      const adminFullCookie = `${AUTH_ACCESS_COOKIE_NAME}=${adminSession.accessToken}`;

      // Ensure ADMIN does not already have GOOGLE linked from previous test
      const adminUser = await ctx.prisma.user.findUniqueOrThrow({ where: { email: 'admin@lms.edu' } });
      await ctx.prisma.oAuthAccount.deleteMany({
        where: { userId: adminUser.id, provider: 'GOOGLE' },
      });

      // 4. Session mismatch check: ADMIN initiates intent=link, STUDENT attempts callback -> 403
      const mismatchStart = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/oauth/google?mode=json&intent=link')
        .set('Cookie', adminFullCookie)
        .expect(200);
      const mismatchStateNonce = extractCookieValue(
        mismatchStart.headers['set-cookie'],
        'slms_oauth_state',
      );
      expect(mismatchStateNonce).toBeTruthy();

      const studentLogin = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'student1@lms.edu', password: SEEDED_PASSWORD })
        .expect(200);
      const studentCookie = `${AUTH_ACCESS_COOKIE_NAME}=${studentLogin.body.accessToken}`;

      mockedOAuthProfile = {
        providerAccountId: `google-mismatch-${crypto.randomUUID().slice(0, 6)}`,
        email: linkAdminEmail,
        emailVerified: true,
        fullName: 'External Google Identity',
        accessToken: 'ext-tok',
      };

      const mismatchRes = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/auth/oauth/google/callback?code=ext-code&state=${mismatchStart.body.state}&format=json`,
        )
        .set('Cookie', `${studentCookie}; slms_oauth_state=${mismatchStateNonce}`)
        .expect(403);
      expect(mismatchRes.body.errorCode).toBe('OAUTH_LINK_SESSION_MISMATCH');

      // 5. Valid authenticated cookie-only cross-email link + concurrent GETDEL single-use check
      const linkStart = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/oauth/google?mode=json&intent=link')
        .set('Cookie', adminFullCookie)
        .expect(200);
      const linkStateNonce = extractCookieValue(
        linkStart.headers['set-cookie'],
        'slms_oauth_state',
      );
      expect(linkStateNonce).toBeTruthy();
      const extGoogleSub = `google-cross-email-${crypto.randomUUID().slice(0, 8)}`;
      const extGoogleEmail = `external.personal.${crypto.randomUUID().slice(0, 6)}@gmail.com`;
      mockedOAuthProfile = {
        providerAccountId: extGoogleSub,
        email: extGoogleEmail,
        emailVerified: true,
        fullName: 'Admin External Google',
        accessToken: 'ext-tok-2',
      };

      const combinedCookieHeader = `${adminFullCookie}; slms_oauth_state=${linkStateNonce}`;
      const [cbA, cbB] = await Promise.all([
        request(ctx.app.getHttpServer())
          .get(
            `/api/v1/auth/oauth/google/callback?code=ext-code&state=${linkStart.body.state}&format=json`,
          )
          .set('Cookie', combinedCookieHeader),
        request(ctx.app.getHttpServer())
          .get(
            `/api/v1/auth/oauth/google/callback?code=ext-code&state=${linkStart.body.state}&format=json`,
          )
          .set('Cookie', combinedCookieHeader),
      ]);

      const statuses = [cbA.status, cbB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 401]);

      const winner = cbA.status === 200 ? cbA : cbB;
      // Mandatory TOTP gate MUST remain enforced after OAuth linking
      expect([
        AuthChallenge.TFA_SETUP_REQUIRED,
        AuthChallenge.TFA_VERIFY_REQUIRED,
      ]).toContain(winner.body.challenge);
      expect(winner.body.user.tfaVerified).toBe(false);

      const linkedRow = await ctx.prisma.oAuthAccount.findUnique({
        where: {
          provider_providerAccountId: {
            provider: 'GOOGLE',
            providerAccountId: extGoogleSub,
          },
        },
      });
      expect(linkedRow?.userId).toBe(adminUser.id);
      expect(linkedRow?.providerEmail).toBe(extGoogleEmail);
    });
  });

  describe('US-007 — Mandatory RFC 6238 TOTP 2FA Onboarding, Replay Block & Single-Use Recovery Codes', () => {
    it('blocks SYSADMIN before 2FA, completes setup/enable, blocks OTP replay in 30s window, and consumes recovery code once', async () => {
      await resetUserTotpToUnenrolled(ctx.prisma, 'sysadmin@lms.edu');
      const totp = authenticator.clone({ digits: 6, step: 30, window: 1 });

      // 1. Login returns TFA_SETUP_REQUIRED
      const loginRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'sysadmin@lms.edu', password: SEEDED_PASSWORD })
        .expect(200);

      const loginBody = loginRes.body as ApiSchemas['AuthTokenResponseDto'];
      expect(loginBody.challenge).toBe(AuthChallenge.TFA_SETUP_REQUIRED);

      // Privileged endpoint MUST reject preAuthToken with 403 TOTP_2FA_VERIFICATION_REQUIRED
      const deniedBefore = await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/settings')
        .set('Authorization', `Bearer ${loginBody.accessToken}`)
        .expect(403);
      expect(deniedBefore.body.errorCode).toBe('TOTP_2FA_VERIFICATION_REQUIRED');

      // 2. Setup TOTP & enable with 6-digit RFC 6238 code
      const setupRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/2fa/setup')
        .set('Authorization', `Bearer ${loginBody.accessToken}`)
        .send({})
        .expect(200);
      const setupBody = setupRes.body as ApiSchemas['TotpSetupResponseDto'];
      expect(setupBody.qrCodeDataUrl).toContain('data:image/png;base64,');

      const firstOtp = totp.generate(setupBody.secret);
      await ctx.redis.del(`totp:replay:${loginBody.user.id}:${firstOtp}`);

      const enableRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/2fa/enable')
        .set('Authorization', `Bearer ${loginBody.accessToken}`)
        .send({ code: firstOtp })
        .expect(200);

      const enableBody = enableRes.body as ApiSchemas['EnableTotpResponseDto'];
      expect(enableBody.recoveryCodes).toHaveLength(10);
      expect(enableBody.user.tfaVerified).toBe(true);

      // Privileged SysAdmin endpoint now returns 200 OK
      await request(ctx.app.getHttpServer())
        .get('/api/v1/sysadmin/settings')
        .set('Authorization', `Bearer ${enableBody.accessToken}`)
        .expect(200);

      // 3. Re-login -> TFA_VERIFY_REQUIRED -> Replaying exact same OTP within 30s window is blocked!
      const secondLogin = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'sysadmin@lms.edu', password: SEEDED_PASSWORD })
        .expect(200);
      expect(secondLogin.body.challenge).toBe(AuthChallenge.TFA_VERIFY_REQUIRED);

      const replayRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/2fa/verify')
        .set('Authorization', `Bearer ${secondLogin.body.accessToken}`)
        .send({ code: firstOtp })
        .expect(401);
      expect(replayRes.body.errorCode).toBe('TOTP_CODE_REPLAY_DETECTED');

      // 4. Consume single-use recovery code -> succeeds once, then rejects replay!
      const recoveryCodeZero = enableBody.recoveryCodes[0]!;
      const recoverySuccess = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/2fa/verify')
        .set('Authorization', `Bearer ${secondLogin.body.accessToken}`)
        .send({ code: recoveryCodeZero })
        .expect(200);
      expect(recoverySuccess.body.user.tfaVerified).toBe(true);

      const thirdLogin = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'sysadmin@lms.edu', password: SEEDED_PASSWORD })
        .expect(200);

      const reusedRecovery = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/2fa/verify')
        .set('Authorization', `Bearer ${thirdLogin.body.accessToken}`)
        .send({ code: recoveryCodeZero })
        .expect(401);
      expect(reusedRecovery.body.errorCode).toBe('INVALID_RECOVERY_CODE');

      // Meanwhile STUDENT accesses /api/v1/sections without 2FA
      const studentSess = await loginStandardUser(ctx.app, 'student1@lms.edu');
      await request(ctx.app.getHttpServer())
        .get('/api/v1/sections')
        .set('Authorization', `Bearer ${studentSess.accessToken}`)
        .expect(200);
    });
  });

  describe('US-008 — Device Session Inventory & Anti-IDOR Remote Revocation', () => {
    it('lists active device sessions, blocks cross-user session revocation (403), and revokes own remote session', async () => {
      const student1Laptop = await loginStandardUser(ctx.app, 'student1@lms.edu');
      const student1Mobile = await loginStandardUser(ctx.app, 'student1@lms.edu');
      const student2Session = await loginStandardUser(ctx.app, 'student2@lms.edu');

      const s1ListRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/sessions')
        .set('Authorization', `Bearer ${student1Laptop.accessToken}`)
        .expect(200);
      const s1Sessions = s1ListRes.body as ApiSchemas['DeviceSessionItemDto'][];
      expect(s1Sessions.length).toBeGreaterThanOrEqual(2);
      expect(s1Sessions.some((s) => s.isCurrent)).toBe(true);

      const s2ListRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/sessions')
        .set('Authorization', `Bearer ${student2Session.accessToken}`)
        .expect(200);
      const s2SessionId = (s2ListRes.body as ApiSchemas['DeviceSessionItemDto'][])[0]!.id;

      // Student 1 attempting to DELETE Student 2's sessionId MUST return 403 Forbidden
      await request(ctx.app.getHttpServer())
        .delete(`/api/v1/auth/sessions/${s2SessionId}`)
        .set('Authorization', `Bearer ${student1Laptop.accessToken}`)
        .expect(403);

      // Student 1 revoking own mobile session succeeds and immediately blocks mobile token
      const mobileSessionId = student1Mobile.refreshCookieValue.split('.')[0]!;
      await request(ctx.app.getHttpServer())
        .delete(`/api/v1/auth/sessions/${mobileSessionId}`)
        .set('Authorization', `Bearer ${student1Laptop.accessToken}`)
        .expect(200);

      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${student1Mobile.accessToken}`)
        .expect(401);
    });
  });
});
