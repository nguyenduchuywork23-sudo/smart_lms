import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Response } from 'express';
import {
  GlobalRole as PrismaGlobalRole,
  OAuthProvider as PrismaOAuthProvider,
  UserStatus as PrismaUserStatus,
} from '@prisma/client';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AUTH_REFRESH_COOKIE_NAME,
  AuthChallenge,
  AuthTokenScope,
  GlobalRole,
  OAuthProvider,
} from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { clearDualAuthCookies, setDualAuthCookies } from './auth-cookie.util';
import { OAuthLinkingService, OAuthProviderClientService } from './oauth-linking.service';
import { SessionService } from './session.service';
import { TokenRotationService } from './token-rotation.service';

describe('Dual Cookies, OAuthLinkingService & SessionService', () => {
  it('sets and clears BOTH slms_rt and slms_at HttpOnly cookies (Constraint #3)', () => {
    const cookieMock = jest.fn();
    const clearCookieMock = jest.fn();
    const res = {
      cookie: cookieMock,
      clearCookie: clearCookieMock,
    } as unknown as Response;

    setDualAuthCookies(res, 'jwt-access-123', 'sess-id.raw-secret');

    expect(cookieMock).toHaveBeenCalledWith(
      AUTH_REFRESH_COOKIE_NAME,
      'sess-id.raw-secret',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: 604800 * 1000,
      }),
    );
    expect(cookieMock).toHaveBeenCalledWith(
      AUTH_ACCESS_COOKIE_NAME,
      'jwt-access-123',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 900 * 1000,
      }),
    );

    clearDualAuthCookies(res);
    expect(clearCookieMock).toHaveBeenCalledTimes(2);
  });

  it('rejects unverified OAuth2 email and enforces 2FA gate on ADMIN OAuth2 login', async () => {
    const adminUser = {
      id: 'admin-1',
      email: 'admin@lms.edu',
      fullName: 'Admin',
      institutionalCode: 'ADM-1',
      giteaUsername: null,
      role: PrismaGlobalRole.ADMIN,
      status: PrismaUserStatus.ACTIVE,
      totpEnabled: true,
      passwordHash: 'hash',
      lastLoginAt: new Date(),
      oauthAccounts: [],
    };

    const mockPrisma = {
      oAuthAccount: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'oa-1' }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue(adminUser),
        update: jest.fn().mockResolvedValue(adminUser),
      },
    } as unknown as PrismaService;

    const mockRotation = {
      issueNewSession: jest.fn().mockResolvedValue({
        challenge: AuthChallenge.TFA_VERIFY_REQUIRED,
        accessToken: 'pre-auth-jwt',
        preAuthToken: 'pre-auth-jwt',
        refreshTokenCookie: 's1.sec',
        sessionId: 's1',
        jti: 'j1',
        expiresIn: 900,
        user: {
          id: adminUser.id,
          email: adminUser.email,
          role: GlobalRole.ADMIN,
          totpEnabled: true,
          tfaVerified: false,
        },
      }),
    } as unknown as TokenRotationService;

    const service = new OAuthLinkingService(
      mockPrisma,
      {} as RedisService,
      { record: jest.fn().mockResolvedValue({ id: 'a1' }) } as unknown as AuditService,
      mockRotation,
      {} as OAuthProviderClientService,
    );

    await expect(
      service.linkAndIssueSession(
        OAuthProvider.GOOGLE,
        {
          providerAccountId: 'g-123',
          email: 'admin@lms.edu',
          emailVerified: false,
        },
        { ipAddress: '127.0.0.1', userAgent: 'Jest', deviceInfo: null },
      ),
    ).rejects.toThrow(ForbiddenException);

    const issued = await service.linkAndIssueSession(
      OAuthProvider.GOOGLE,
      {
        providerAccountId: 'g-123',
        email: 'admin@lms.edu',
        emailVerified: true,
      },
      { ipAddress: '127.0.0.1', userAgent: 'Jest', deviceInfo: null },
    );

    expect(issued.challenge).toBe(AuthChallenge.TFA_VERIFY_REQUIRED);
    expect(issued.user.tfaVerified).toBe(false);
  });

  it('blocks unlinking the last OAuth2 factor when user has no password (CANNOT_UNLINK_LAST_AUTH_FACTOR)', async () => {
    const mockPrisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'u-sso-only',
          role: PrismaGlobalRole.STUDENT,
          passwordHash: null,
          oauthAccounts: [
            {
              id: 'oa-1',
              provider: PrismaOAuthProvider.GOOGLE,
              providerEmail: 'sso@lms.edu',
            },
          ],
        }),
      },
    } as unknown as PrismaService;

    const service = new OAuthLinkingService(
      mockPrisma,
      {} as RedisService,
      { record: jest.fn() } as unknown as AuditService,
      {} as TokenRotationService,
      {} as OAuthProviderClientService,
    );

    await expect(
      service.unlinkProvider('u-sso-only', 'google', {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
        deviceInfo: null,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents Student A from revoking Student B device session (403 IDOR)', async () => {
    const mockPrisma = {
      refreshTokenSession: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'session-of-student-b',
          userId: 'student-b-id',
          deviceInfo: 'Safari on macOS',
        }),
      },
    } as unknown as PrismaService;

    const sessionService = new SessionService(
      mockPrisma,
      {} as TokenRotationService,
      { record: jest.fn() } as unknown as AuditService,
    );

    const studentA: AuthenticatedUser = {
      id: 'student-a-id',
      sub: 'student-a-id',
      email: 'student1@lms.edu',
      role: GlobalRole.STUDENT,
      tfaEnabled: false,
      tfaVerified: false,
      sessionId: 'sess-a',
      jti: 'jti-a',
      scope: AuthTokenScope.FULL,
    };

    await expect(
      sessionService.revokeDeviceSession(studentA, 'session-of-student-b', {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
        deviceInfo: null,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
