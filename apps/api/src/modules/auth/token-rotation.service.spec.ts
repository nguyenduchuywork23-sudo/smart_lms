import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { GlobalRole as PrismaGlobalRole, UserStatus as PrismaUserStatus } from '@prisma/client';
import { AuthChallenge, GlobalRole } from '@smart-lms/shared';
import { AuditService, RedisService, sha256Hex } from '../../common';
import { PrismaService } from '../../prisma';
import {
  summarizeDeviceFromUserAgent,
  TokenRotationService,
  UserWithOAuth,
} from './token-rotation.service';

describe('TokenRotationService (Rotation & Reuse Detection)', () => {
  const jwtService = new JwtService({
    secret: 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure',
  });

  const sampleStudent: UserWithOAuth = {
    id: '00000000-0000-4000-8000-000000000010',
    email: 'student1@lms.edu',
    passwordHash: 'hashed',
    fullName: 'Tran Thu Ha',
    institutionalCode: 'STU-2026001',
    giteaUsername: 'student1-lms',
    giteaUserId: null,
    role: PrismaGlobalRole.STUDENT,
    status: PrismaUserStatus.ACTIVE,
    totpEnabled: false,
    lastLoginAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    oauthAccounts: [],
  };

  it('hashes refresh token secret with SHA-256 and rotates Token_A -> Token_B in same family', async () => {
    const sessions = new Map<string, Record<string, unknown>>();
    const redisStore = new Map<string, string>();

    const mockPrisma = {
      refreshTokenSession: {
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
          const row = { ...data, revokedAt: null, createdAt: new Date() };
          sessions.set(String(data.id), row);
          return row;
        }),
        findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => {
          const row = sessions.get(where.id);
          if (!row) return null;
          return { ...row, user: sampleStudent };
        }),
        update: jest.fn().mockImplementation(
          async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const cur = sessions.get(where.id) ?? {};
            const updated = { ...cur, ...data };
            sessions.set(where.id, updated);
            return updated;
          },
        ),
      },
      $transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockPrisma),
      ),
    } as unknown as PrismaService;

    const mockRedis = {
      set: jest.fn().mockImplementation(async (k: string, v: string) => {
        redisStore.set(k, v);
      }),
      get: jest.fn().mockImplementation(async (k: string) => redisStore.get(k) ?? null),
      del: jest.fn().mockImplementation(async (...keys: string[]) => {
        for (const k of keys) redisStore.delete(k);
        return keys.length;
      }),
      saddWithTtl: jest.fn().mockResolvedValue(undefined),
    } as unknown as RedisService;

    const mockAudit = {
      record: jest.fn().mockResolvedValue({ id: 'a1' }),
    } as unknown as AuditService;

    const service = new TokenRotationService(mockPrisma, jwtService, mockRedis, mockAudit);

    const issued = await service.issueNewSession(sampleStudent, {
      ipAddress: '127.0.0.1',
      userAgent: 'Jest',
      deviceInfo: null,
    });

    expect(issued.challenge).toBe(AuthChallenge.NONE);
    const [sessionAId, rawSecretA] = issued.refreshTokenCookie.split('.');
    const storedA = sessions.get(sessionAId!)!;
    expect(storedA.tokenHash).toBe(sha256Hex(rawSecretA!));
    expect(storedA.tokenHash).not.toBe(rawSecretA);

    const rotated = await service.rotateRefreshToken(issued.refreshTokenCookie, {
      ipAddress: '127.0.0.1',
      userAgent: 'Jest',
      deviceInfo: null,
    });

    expect(rotated.sessionId).not.toBe(sessionAId);
    const updatedA = sessions.get(sessionAId!)!;
    const createdB = sessions.get(rotated.sessionId)!;
    expect(updatedA.revokedAt).toBeInstanceOf(Date);
    expect(updatedA.replacedBySessionId).toBe(rotated.sessionId);
    expect(createdB.tokenFamilyId).toBe(storedA.tokenFamilyId);
  });

  it('detects Refresh Token Reuse, revokes entire tokenFamilyId, and logs AUTH_REFRESH_TOKEN_REUSE_DETECTED', async () => {
    const familyId = '99999999-9999-4999-8999-999999999999';
    const updateManyMock = jest.fn().mockResolvedValue({ count: 2 });
    const auditRecordMock = jest.fn().mockResolvedValue({ id: 'audit-reuse' });
    const redisDelMock = jest.fn().mockResolvedValue(2);
    const redisSetMock = jest.fn().mockResolvedValue(undefined);

    const mockPrisma = {
      refreshTokenSession: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'session-a',
          userId: sampleStudent.id,
          tokenFamilyId: familyId,
          tokenHash: sha256Hex('secret-a'),
          revokedAt: new Date('2026-12-02T08:00:00.000Z'), // Already rotated!
          expiresAt: new Date(Date.now() + 86_400_000),
          user: sampleStudent,
        }),
        findMany: jest.fn().mockResolvedValue([
          { id: 'session-a', revokedAt: new Date() },
          { id: 'session-b', revokedAt: null },
        ]),
        updateMany: updateManyMock,
      },
    } as unknown as PrismaService;

    const mockRedis = {
      del: redisDelMock,
      set: redisSetMock,
    } as unknown as RedisService;

    const mockAudit = { record: auditRecordMock } as unknown as AuditService;

    const service = new TokenRotationService(mockPrisma, jwtService, mockRedis, mockAudit);

    await expect(
      service.rotateRefreshToken('session-a.secret-a', {
        ipAddress: '192.168.1.50',
        userAgent: 'AttackerClient',
        deviceInfo: null,
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tokenFamilyId: familyId, revokedAt: null },
      }),
    );
    expect(redisDelMock).toHaveBeenCalledWith('rt:session:session-a', 'rt:session:session-b');
    expect(auditRecordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: sampleStudent.id,
        actorRole: GlobalRole.STUDENT,
        action: 'AUTH_REFRESH_TOKEN_REUSE_DETECTED',
        targetId: familyId,
      }),
    );
  });

  it('covers summarizeDeviceFromUserAgent, determineLoginGate, malformed/expired/mismatched/locked refresh tokens, upgrade, revokeAll, unblock & blacklistJti', async () => {
    expect(summarizeDeviceFromUserAgent(null)).toBeNull();
    expect(summarizeDeviceFromUserAgent('Edg/120 Windows')).toBe('Edge on Windows');
    expect(summarizeDeviceFromUserAgent('Chrome/120 Mac OS')).toBe('Chrome on macOS');
    expect(summarizeDeviceFromUserAgent('Firefox/120 Linux')).toBe('Firefox on Linux');
    expect(summarizeDeviceFromUserAgent('Safari/17 Android')).toBe('Safari on Android');
    expect(summarizeDeviceFromUserAgent('Playwright iPhone')).toBe('Playwright on iOS');
    expect(summarizeDeviceFromUserAgent('CustomClient')).toBe('Browser/API Client on Unknown OS');

    const mockPrisma = {
      refreshTokenSession: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([{ id: 's1' }]),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockPrisma),
      ),
    } as unknown as PrismaService;
    const mockRedis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(1),
      saddWithTtl: jest.fn().mockResolvedValue(undefined),
      smembers: jest.fn().mockResolvedValue(['j1', 'j2']),
    } as unknown as RedisService;
    const mockAudit = { record: jest.fn().mockResolvedValue({}) } as unknown as AuditService;

    const service = new TokenRotationService(mockPrisma, jwtService, mockRedis, mockAudit);
    const meta = { ipAddress: '127.0.0.1', userAgent: 'Chrome/120 Linux', deviceInfo: null };

    // determineLoginGate branches
    expect(service.determineLoginGate({ role: GlobalRole.SYSADMIN, totpEnabled: false }).challenge).toBe(
      AuthChallenge.TFA_SETUP_REQUIRED,
    );
    expect(service.determineLoginGate({ role: GlobalRole.TEACHER, totpEnabled: true }).challenge).toBe(
      AuthChallenge.TFA_VERIFY_REQUIRED,
    );
    expect(service.determineLoginGate({ role: GlobalRole.STUDENT, totpEnabled: false }).challenge).toBe(
      AuthChallenge.NONE,
    );

    // Missing / malformed / not-found refresh tokens
    await expect(service.rotateRefreshToken(undefined, meta)).rejects.toThrow(UnauthorizedException);
    await expect(service.rotateRefreshToken('.secret', meta)).rejects.toThrow(UnauthorizedException);
    (mockPrisma.refreshTokenSession.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(service.rotateRefreshToken('missing.secret', meta)).rejects.toThrow(
      UnauthorizedException,
    );

    // Wrong secret hash
    (mockPrisma.refreshTokenSession.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 's1',
      userId: sampleStudent.id,
      tokenFamilyId: 'fam-1',
      tokenHash: sha256Hex('correct-secret'),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: sampleStudent,
    });
    await expect(service.rotateRefreshToken('s1.wrong-secret', meta)).rejects.toThrow(
      UnauthorizedException,
    );

    // Expired session
    (mockPrisma.refreshTokenSession.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 's1',
      userId: sampleStudent.id,
      tokenFamilyId: 'fam-1',
      tokenHash: sha256Hex('secret'),
      revokedAt: null,
      expiresAt: new Date(Date.now() - 1000),
      user: sampleStudent,
    });
    await expect(service.rotateRefreshToken('s1.secret', meta)).rejects.toThrow(
      UnauthorizedException,
    );

    // Inactive/locked user
    (mockPrisma.refreshTokenSession.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 's1',
      userId: sampleStudent.id,
      tokenFamilyId: 'fam-1',
      tokenHash: sha256Hex('secret'),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { ...sampleStudent, status: PrismaUserStatus.LOCKED },
    });
    await expect(service.rotateRefreshToken('s1.secret', meta)).rejects.toThrow(
      UnauthorizedException,
    );

    // upgradeSessionAfter2fa
    (mockPrisma.refreshTokenSession.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'prev-1',
      tokenFamilyId: 'fam-1',
      revokedAt: null,
    });
    const upgraded = await service.upgradeSessionAfter2fa(sampleStudent, 'prev-1', 'old-jti', meta);
    expect(upgraded.user.tfaVerified).toBe(true);

    // revokeAllUserSessions with block flag, unblockUserTokens, blacklistJti empty/valid
    await expect(service.revokeAllUserSessions(sampleStudent.id, 'LOCKED', true)).resolves.toBe(1);
    await service.unblockUserTokens(sampleStudent.id);
    await service.blacklistJti('');
    await service.blacklistJti('jti-x');
    expect(mockRedis.del).toHaveBeenCalledWith(`rt:user-blocked:${sampleStudent.id}`);
  });
});
