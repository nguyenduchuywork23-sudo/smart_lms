import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  OAuthProvider as PrismaOAuthProvider,
  UserStatus as PrismaUserStatus,
} from '@prisma/client';
import {
  AuthChallenge,
  AuthTokenScope,
  GlobalRole,
  OAuthProvider,
} from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { OAuthLinkingService, OAuthProviderClientService } from './oauth-linking.service';
import { TokenRotationService } from './token-rotation.service';

describe('OAuthLinkingService (US-006 Fail-Closed State, Browser Binding, Linking & TOTP Gate)', () => {
  const redisStore = new Map<string, string>();
  const mockRedis = {
    set: jest.fn(async (key: string, val: string) => {
      redisStore.set(key, val);
    }),
    get: jest.fn(async (key: string) => redisStore.get(key) ?? null),
    getdel: jest.fn(async (key: string) => {
      const val = redisStore.get(key) ?? null;
      redisStore.delete(key);
      return val;
    }),
    del: jest.fn(async (key: string) => {
      const existed = redisStore.delete(key);
      return existed ? 1 : 0;
    }),
  } as unknown as RedisService;

  const mockAudit = {
    record: jest.fn().mockResolvedValue({}),
  } as unknown as AuditService;

  const mockProviderClient = {
    exchangeCodeForProfile: jest.fn(),
  } as unknown as OAuthProviderClientService;

  const mockTokenRotation = {
    issueNewSession: jest.fn(),
  } as unknown as TokenRotationService;

  const mockPrisma = {
    oAuthAccount: {
      findUnique: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) => cb(mockPrisma)),
  } as unknown as PrismaService;

  const service = new OAuthLinkingService(
    mockPrisma,
    mockRedis,
    mockAudit,
    mockTokenRotation,
    mockProviderClient,
  );

  const meta = { ipAddress: '127.0.0.1', userAgent: 'Jest', deviceInfo: null };

  const adminAuthedUser: AuthenticatedUser = {
    id: '11111111-1111-4111-8111-111111111111',
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'admin@lms.edu',
    role: GlobalRole.ADMIN,
    tfaEnabled: true,
    tfaVerified: true,
    jti: 'jti-1',
    sessionId: 'sess-1',
    scope: AuthTokenScope.FULL,
  };

  beforeEach(() => {
    redisStore.clear();
    jest.clearAllMocks();
  });

  it('rejects missing state, missing browser cookie, expired/replayed state, provider mismatch, and cross-browser nonce mismatch (fail-closed 401)', async () => {
    const start = await service.buildAuthorizationRedirect('google');
    expect(start.state).toHaveLength(48);
    expect(start.browserNonce).toHaveLength(48);
    expect(start.intent).toBe('login');

    // Missing state
    await expect(
      service.handleCallback('google', 'code', undefined, meta, undefined, undefined, start.browserNonce),
    ).rejects.toThrow(UnauthorizedException);

    // Missing browser cookie
    await expect(
      service.handleCallback('google', 'code', start.state, meta, undefined, undefined, undefined),
    ).rejects.toThrow(UnauthorizedException);

    // Provider mismatch consumes the state so it cannot be replayed
    await expect(
      service.handleCallback('gitea', 'code', start.state, meta, undefined, undefined, start.browserNonce),
    ).rejects.toThrow(UnauthorizedException);
    expect(redisStore.has(`oauth:state:${start.state}`)).toBe(false);

    // Replay of consumed state fails closed
    await expect(
      service.handleCallback('google', 'code', start.state, meta, undefined, undefined, start.browserNonce),
    ).rejects.toThrow(UnauthorizedException);

    // Cross-browser nonce mismatch fails closed
    const start2 = await service.buildAuthorizationRedirect('google');
    await expect(
      service.handleCallback('google', 'code', start2.state, meta, undefined, undefined, 'different-browser-nonce'),
    ).rejects.toThrow(UnauthorizedException);

    // Expired timestamp inside stored payload fails closed
    const start3 = await service.buildAuthorizationRedirect('google');
    const raw = JSON.parse(redisStore.get(`oauth:state:${start3.state}`)!) as Record<string, unknown>;
    raw.createdAt = Date.now() - 400_000;
    redisStore.set(`oauth:state:${start3.state}`, JSON.stringify(raw));
    await expect(
      service.handleCallback('google', 'code', start3.state, meta, undefined, undefined, start3.browserNonce),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('enforces atomic single-use GETDEL when two concurrent OAuth callbacks race with the same state', async () => {
    const start = await service.buildAuthorizationRedirect('google');
    (mockPrisma.oAuthAccount.findUnique as jest.Mock).mockResolvedValue(null);
    (mockPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      email: 'student@lms.edu',
      role: GlobalRole.STUDENT,
      status: PrismaUserStatus.ACTIVE,
      totpEnabled: false,
      oauthAccounts: [],
    });
    (mockPrisma.oAuthAccount.create as jest.Mock).mockResolvedValue({ id: 'oa-race' });
    (mockPrisma.user.update as jest.Mock).mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333333',
      email: 'student@lms.edu',
      role: GlobalRole.STUDENT,
      status: PrismaUserStatus.ACTIVE,
      totpEnabled: false,
      oauthAccounts: [],
    });
    (mockTokenRotation.issueNewSession as jest.Mock).mockResolvedValue({
      challenge: AuthChallenge.NONE,
      accessToken: 'stu-jwt',
      refreshTokenCookie: 'stu-rt',
      expiresIn: 900,
      user: { id: '33333333-3333-4333-8333-333333333333', role: GlobalRole.STUDENT, tfaVerified: false },
    });

    const profile = {
      providerAccountId: 'google-race-1',
      email: 'student@lms.edu',
      emailVerified: true,
    };

    const [r1, r2] = await Promise.allSettled([
      service.handleCallback('google', 'code', start.state, meta, undefined, profile, start.browserNonce),
      service.handleCallback('google', 'code', start.state, meta, undefined, profile, start.browserNonce),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(UnauthorizedException);
    expect(mockRedis.getdel).toHaveBeenCalledTimes(2);
  });

  it('enforces auth + 2FA scope on intent=link, verifies callback session ownership, links cross-email account, and preserves TOTP gate', async () => {
    // Invalid intent -> 400
    await expect(service.buildAuthorizationRedirect('google', undefined, 'invalid')).rejects.toThrow(
      BadRequestException,
    );

    // Unauthenticated intent=link -> 401
    await expect(service.buildAuthorizationRedirect('google', undefined, 'link')).rejects.toThrow(
      UnauthorizedException,
    );

    // Pre-2FA session cannot start intent=link -> 403
    await expect(
      service.buildAuthorizationRedirect(
        'google',
        { ...adminAuthedUser, scope: AuthTokenScope.TFA_VERIFY, tfaVerified: false },
        'link',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Authenticated link start succeeds and binds linkUserId
    const linkStart = await service.buildAuthorizationRedirect('google', adminAuthedUser, 'link');
    expect(linkStart.intent).toBe('link');

    // Callback from a different user -> 403 OAUTH_LINK_SESSION_MISMATCH
    await expect(
      service.handleCallback(
        'google',
        'code',
        linkStart.state,
        meta,
        { ...adminAuthedUser, sub: '22222222-2222-4222-8222-222222222222' },
        {
          providerAccountId: 'google-sub-1',
          email: 'personal.admin@gmail.com',
          emailVerified: true,
        },
        linkStart.browserNonce,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Matching authenticated user links even when external email differs, while still calling issueNewSession (TOTP gate)
    const linkStart2 = await service.buildAuthorizationRedirect('google', adminAuthedUser, 'link');
    (mockPrisma.oAuthAccount.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (mockPrisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: adminAuthedUser.sub,
      email: adminAuthedUser.email,
      role: GlobalRole.ADMIN,
      status: PrismaUserStatus.ACTIVE,
      totpEnabled: true,
      oauthAccounts: [],
    });
    (mockPrisma.oAuthAccount.create as jest.Mock).mockResolvedValueOnce({ id: 'oa-1' });
    (mockPrisma.user.update as jest.Mock).mockResolvedValueOnce({
      id: adminAuthedUser.sub,
      email: adminAuthedUser.email,
      role: GlobalRole.ADMIN,
      status: PrismaUserStatus.ACTIVE,
      totpEnabled: true,
      oauthAccounts: [{ provider: PrismaOAuthProvider.GOOGLE, providerEmail: 'personal.admin@gmail.com' }],
    });
    (mockTokenRotation.issueNewSession as jest.Mock).mockResolvedValueOnce({
      challenge: AuthChallenge.TFA_VERIFY_REQUIRED,
      accessToken: 'pre-auth-jwt',
      refreshTokenCookie: 'rt',
      expiresIn: 300,
      user: { id: adminAuthedUser.sub, role: GlobalRole.ADMIN, tfaVerified: false },
    });

    const result = await service.handleCallback(
      'google',
      'code',
      linkStart2.state,
      meta,
      adminAuthedUser,
      {
        providerAccountId: 'google-sub-1',
        email: 'personal.admin@gmail.com',
        emailVerified: true,
        accessToken: 'google-at',
      },
      linkStart2.browserNonce,
    );

    expect(result.challenge).toBe(AuthChallenge.TFA_VERIFY_REQUIRED);
    expect(result.user.tfaVerified).toBe(false);
    expect(mockPrisma.oAuthAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: adminAuthedUser.sub,
          provider: PrismaOAuthProvider.GOOGLE,
          providerAccountId: 'google-sub-1',
          providerEmail: 'personal.admin@gmail.com',
        }),
      }),
    );
  });

  it('rejects unverified email, account owned by another user, and duplicate provider link on same user', async () => {
    // Unverified email -> 403
    await expect(
      service.linkAndIssueSession(
        OAuthProvider.GOOGLE,
        { providerAccountId: 'g1', email: 'a@lms.edu', emailVerified: false },
        meta,
      ),
    ).rejects.toThrow(ForbiddenException);

    // External account already linked to another user -> 403
    (mockPrisma.oAuthAccount.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'oa-existing',
      userId: 'other-user-id',
      user: { id: 'other-user-id', oauthAccounts: [] },
    });
    await expect(
      service.linkAndIssueSession(
        OAuthProvider.GOOGLE,
        { providerAccountId: 'g-taken', email: 'a@lms.edu', emailVerified: true },
        meta,
        adminAuthedUser.sub,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Same user already linked a different Google account -> 403
    (mockPrisma.oAuthAccount.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (mockPrisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: adminAuthedUser.sub,
      status: PrismaUserStatus.ACTIVE,
      oauthAccounts: [{ provider: PrismaOAuthProvider.GOOGLE, providerAccountId: 'old-sub' }],
    });
    await expect(
      service.linkAndIssueSession(
        OAuthProvider.GOOGLE,
        { providerAccountId: 'new-sub', email: 'a@lms.edu', emailVerified: true },
        meta,
        adminAuthedUser.sub,
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
