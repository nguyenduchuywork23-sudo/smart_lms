import * as fs from 'fs';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { authenticator } from 'otplib';
import request from 'supertest';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_REFRESH_COOKIE_NAME,
  AuthChallenge,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { AppModule } from '../src/app.module';
import { configureNestApplication } from '../src/bootstrap';
import { decryptAes256Gcm, RedisService } from '../src/common';
import { PrismaService } from '../src/prisma';

export const SEEDED_PASSWORD = 'SmartLms@2026!';

export function loadDotEnvForTests(): void {
  const candidates = [
    path.resolve(__dirname, '../../../.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '.env'),
  ];

  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        const val = line.slice(eqIdx + 1).trim();
        if (process.env[key] === undefined) {
          process.env[key] = val;
        }
      }
      break;
    }
  }
}

loadDotEnvForTests();

export interface E2eContext {
  app: INestApplication;
  prisma: PrismaService;
  redis: RedisService;
}

export async function createE2eTestApp(
  customize?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
): Promise<E2eContext> {
  loadDotEnvForTests();
  let builder = Test.createTestingModule({
    imports: [AppModule],
  });
  if (customize) {
    builder = customize(builder);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureNestApplication(app);
  await app.init();

  return {
    app,
    prisma: app.get(PrismaService),
    redis: app.get(RedisService),
  };
}

export function extractCookieValue(
  setCookieHeader: string[] | string | undefined,
  cookieName: string,
): string | null {
  if (!setCookieHeader) return null;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const entry of list) {
    const firstPart = entry.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(`${cookieName}=`)) {
      return firstPart.slice(cookieName.length + 1);
    }
  }
  return null;
}

export interface AuthenticatedTestSession {
  accessToken: string;
  refreshCookieValue: string;
  cookieHeader: string;
  recoveryCodes?: string[];
  user: ApiSchemas['AuthUserProfileDto'];
}

export async function loginStandardUser(
  app: INestApplication,
  email: string,
  password = SEEDED_PASSWORD,
): Promise<AuthenticatedTestSession> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password })
    .expect(200);

  const body = res.body as ApiSchemas['AuthTokenResponseDto'];
  const rawSetCookies = res.headers['set-cookie'];
  const atCookie = extractCookieValue(rawSetCookies, AUTH_ACCESS_COOKIE_NAME) ?? body.accessToken;
  const rtCookie = extractCookieValue(rawSetCookies, AUTH_REFRESH_COOKIE_NAME) ?? '';

  return {
    accessToken: body.accessToken,
    refreshCookieValue: rtCookie,
    cookieHeader: `${AUTH_ACCESS_COOKIE_NAME}=${atCookie}; ${AUTH_REFRESH_COOKIE_NAME}=${rtCookie}`,
    user: body.user,
  };
}

export async function loginPrivilegedWith2fa(
  ctx: E2eContext,
  email: string,
  password = SEEDED_PASSWORD,
): Promise<AuthenticatedTestSession> {
  const totp = authenticator.clone({ digits: 6, step: 30, window: 1 });
  const loginRes = await request(ctx.app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password })
    .expect(200);

  const loginBody = loginRes.body as ApiSchemas['AuthTokenResponseDto'];
  const preToken = loginBody.preAuthToken ?? loginBody.accessToken;

  if (loginBody.challenge === AuthChallenge.TFA_SETUP_REQUIRED) {
    const setupRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/2fa/setup')
      .set('Authorization', `Bearer ${preToken}`)
      .send({})
      .expect(200);

    const setupBody = setupRes.body as ApiSchemas['TotpSetupResponseDto'];
    const otp = totp.generate(setupBody.secret);
    await ctx.redis.del(`totp:replay:${loginBody.user.id}:${otp}`);

    const enableRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/2fa/enable')
      .set('Authorization', `Bearer ${preToken}`)
      .send({ code: otp })
      .expect(200);

    const enableBody = enableRes.body as ApiSchemas['EnableTotpResponseDto'];
    const setCookies = enableRes.headers['set-cookie'];
    const at = extractCookieValue(setCookies, AUTH_ACCESS_COOKIE_NAME) ?? enableBody.accessToken;
    const rt = extractCookieValue(setCookies, AUTH_REFRESH_COOKIE_NAME) ?? '';

    return {
      accessToken: enableBody.accessToken,
      refreshCookieValue: rt,
      cookieHeader: `${AUTH_ACCESS_COOKIE_NAME}=${at}; ${AUTH_REFRESH_COOKIE_NAME}=${rt}`,
      recoveryCodes: enableBody.recoveryCodes,
      user: enableBody.user,
    };
  }

  if (loginBody.challenge === AuthChallenge.TFA_VERIFY_REQUIRED) {
    const secretRow = await ctx.prisma.totpSecret.findUniqueOrThrow({
      where: { userId: loginBody.user.id },
    });
    const encKey =
      process.env.TOTP_ENCRYPTION_KEY ??
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const plaintextSecret = decryptAes256Gcm(
      {
        ciphertext: secretRow.encryptedSecret,
        iv: secretRow.iv,
        authTag: secretRow.authTag,
      },
      encKey,
    );
    const otp = totp.generate(plaintextSecret);
    await ctx.redis.del(`totp:replay:${loginBody.user.id}:${otp}`);

    const verifyRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/2fa/verify')
      .set('Authorization', `Bearer ${preToken}`)
      .send({ code: otp })
      .expect(200);

    const verifyBody = verifyRes.body as ApiSchemas['VerifyTotpResponseDto'];
    const setCookies = verifyRes.headers['set-cookie'];
    const at = extractCookieValue(setCookies, AUTH_ACCESS_COOKIE_NAME) ?? verifyBody.accessToken;
    const rt = extractCookieValue(setCookies, AUTH_REFRESH_COOKIE_NAME) ?? '';

    return {
      accessToken: verifyBody.accessToken,
      refreshCookieValue: rt,
      cookieHeader: `${AUTH_ACCESS_COOKIE_NAME}=${at}; ${AUTH_REFRESH_COOKIE_NAME}=${rt}`,
      user: verifyBody.user,
    };
  }

  const rawSetCookies = loginRes.headers['set-cookie'];
  const at = extractCookieValue(rawSetCookies, AUTH_ACCESS_COOKIE_NAME) ?? loginBody.accessToken;
  const rt = extractCookieValue(rawSetCookies, AUTH_REFRESH_COOKIE_NAME) ?? '';
  return {
    accessToken: loginBody.accessToken,
    refreshCookieValue: rt,
    cookieHeader: `${AUTH_ACCESS_COOKIE_NAME}=${at}; ${AUTH_REFRESH_COOKIE_NAME}=${rt}`,
    user: loginBody.user,
  };
}

export async function resetUserTotpToUnenrolled(
  prisma: PrismaService,
  email: string,
): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return;
  await prisma.totpSecret.deleteMany({ where: { userId: user.id } });
  await prisma.user.update({
    where: { id: user.id },
    data: { totpEnabled: false },
  });
}
