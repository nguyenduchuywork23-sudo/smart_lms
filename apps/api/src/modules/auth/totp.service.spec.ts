import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GlobalRole as PrismaGlobalRole, UserStatus as PrismaUserStatus } from '@prisma/client';
import { AuthChallenge, AuthTokenScope, GlobalRole } from '@smart-lms/shared';
import {
  AuditService,
  AuthenticatedUser,
  decryptAes256Gcm,
  deriveAes256Key,
  encryptAes256Gcm,
  maskSecretJson,
  maskSecretString,
  RedisService,
} from '../../common';
import { PrismaService } from '../../prisma';
import { TokenRotationService } from './token-rotation.service';
import { TotpService } from './totp.service';

describe('TotpService (AES-256-GCM, RFC 6238, Replay Lock & Single-Use Recovery Codes)', () => {
  const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.TOTP_ENCRYPTION_KEY = encKey;

  const sysadminAuthUser: AuthenticatedUser = {
    id: 'sys-id-1',
    sub: 'sys-id-1',
    email: 'sysadmin@lms.edu',
    role: GlobalRole.SYSADMIN,
    tfaEnabled: false,
    tfaVerified: false,
    sessionId: 'sess-pre',
    jti: 'jti-pre',
    scope: AuthTokenScope.TFA_SETUP,
  };

  it('performs lossless AES-256-GCM encrypt/decrypt roundtrip and rejects tampered authTag', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const encrypted = encryptAes256Gcm(secret, encKey);
    expect(encrypted.ciphertext).not.toBe(secret);
    expect(decryptAes256Gcm(encrypted, encKey)).toBe(secret);

    expect(() =>
      decryptAes256Gcm({ ...encrypted, authTag: '00'.repeat(16) }, encKey),
    ).toThrow();
  });

  it('enables TOTP 2FA, issues 10 recovery codes, blocks OTP replay, and consumes recovery code once', async () => {
    interface StoredTotpState {
      encryptedSecret: string;
      iv: string;
      authTag: string;
      recoveryCodesHash: string[];
      verifiedAt: Date | null;
    }

    const holder: { savedTotpSecret: StoredTotpState | null; userTotpEnabled: boolean } = {
      savedTotpSecret: null,
      userTotpEnabled: false,
    };
    const replayLocks = new Set<string>();

    const mockPrisma = {
      user: {
        findUnique: jest.fn().mockImplementation(async () => ({
          id: sysadminAuthUser.sub,
          email: sysadminAuthUser.email,
          fullName: 'SysAdmin',
          institutionalCode: 'SYS-0001',
          giteaUsername: null,
          role: PrismaGlobalRole.SYSADMIN,
          status: PrismaUserStatus.ACTIVE,
          totpEnabled: holder.userTotpEnabled,
          passwordHash: 'hash',
          lastLoginAt: new Date(),
          oauthAccounts: [],
          totpSecret: holder.savedTotpSecret,
        })),
        update: jest.fn().mockImplementation(async ({ data }: { data: { totpEnabled: boolean } }) => {
          holder.userTotpEnabled = data.totpEnabled;
          return {
            id: sysadminAuthUser.sub,
            email: sysadminAuthUser.email,
            fullName: 'SysAdmin',
            institutionalCode: 'SYS-0001',
            giteaUsername: null,
            role: PrismaGlobalRole.SYSADMIN,
            status: PrismaUserStatus.ACTIVE,
            totpEnabled: holder.userTotpEnabled,
            passwordHash: 'hash',
            lastLoginAt: new Date(),
            oauthAccounts: [],
          };
        }),
      },
      totpSecret: {
        upsert: jest.fn().mockImplementation(
          async ({ create }: { create: StoredTotpState }) => {
            holder.savedTotpSecret = create;
            return holder.savedTotpSecret;
          },
        ),
        update: jest.fn().mockImplementation(
          async ({ data }: { data: Partial<StoredTotpState> }) => {
            holder.savedTotpSecret = {
              ...holder.savedTotpSecret!,
              ...data,
            };
            return holder.savedTotpSecret;
          },
        ),
      },
      $transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockPrisma),
      ),
    } as unknown as PrismaService;

    const mockRedis = {
      setNx: jest.fn().mockImplementation(async (key: string) => {
        if (replayLocks.has(key)) return false;
        replayLocks.add(key);
        return true;
      }),
    } as unknown as RedisService;

    const mockAudit = {
      record: jest.fn().mockResolvedValue({ id: 'a1' }),
    } as unknown as AuditService;

    const mockRotation = {
      upgradeSessionAfter2fa: jest.fn().mockResolvedValue({
        challenge: AuthChallenge.NONE,
        accessToken: 'verified-jwt',
        refreshTokenCookie: 'sess-new.secret',
        sessionId: 'sess-new',
        jti: 'jti-new',
        expiresIn: 900,
        user: {
          id: sysadminAuthUser.sub,
          email: sysadminAuthUser.email,
          role: GlobalRole.SYSADMIN,
          totpEnabled: true,
          tfaVerified: true,
        },
      }),
    } as unknown as TokenRotationService;

    const service = new TotpService(mockPrisma, mockRedis, mockAudit, mockRotation);

    const setup = await service.setupTotp(sysadminAuthUser);
    expect(setup.otpauthUrl).toContain('otpauth://totp/');
    expect(setup.qrCodeDataUrl).toContain('data:image/png;base64,');

    const validOtp = service.generateValidCodeForSecret(setup.secret);
    const enabled = await service.enableTotp(sysadminAuthUser, validOtp, {
      ipAddress: '127.0.0.1',
      userAgent: 'Jest',
      deviceInfo: null,
    });

    expect(enabled.recoveryCodes).toHaveLength(10);
    expect(holder.savedTotpSecret?.recoveryCodesHash).toHaveLength(10);

    // Replaying the exact same OTP within the 30s window must fail with 401 TOTP_CODE_REPLAY_DETECTED
    await expect(
      service.verifyTotpOrRecoveryCode(sysadminAuthUser, validOtp, {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
        deviceInfo: null,
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Using recovery code #1 succeeds once and removes its hash atomically
    const firstRecoveryCode = enabled.recoveryCodes[0]!;
    const verifiedViaRecovery = await service.verifyTotpOrRecoveryCode(
      sysadminAuthUser,
      firstRecoveryCode,
      {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
        deviceInfo: null,
      },
    );
    expect(verifiedViaRecovery.accessToken).toBe('verified-jwt');
    expect(holder.savedTotpSecret?.recoveryCodesHash).toHaveLength(9);

    // Replaying consumed recovery code #1 must fail immediately
    await expect(
      service.verifyTotpOrRecoveryCode(sysadminAuthUser, firstRecoveryCode, {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
        deviceInfo: null,
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('returns the exact same unverified TOTP secret across concurrent and consecutive StrictMode setupTotp calls', async () => {
    interface StoredTotpState {
      encryptedSecret: string;
      iv: string;
      authTag: string;
      recoveryCodesHash: string[];
      verifiedAt: Date | null;
    }

    let savedTotpSecret: StoredTotpState | null = null;
    const upsertMock = jest.fn().mockImplementation(
      async ({ create }: { create: StoredTotpState }) => {
        savedTotpSecret = create;
        return savedTotpSecret;
      },
    );

    const mockPrisma = {
      user: {
        findUnique: jest.fn().mockImplementation(async () => ({
          id: sysadminAuthUser.sub,
          email: sysadminAuthUser.email,
          totpEnabled: false,
          totpSecret: savedTotpSecret,
        })),
      },
      totpSecret: {
        upsert: upsertMock,
      },
    } as unknown as PrismaService;

    const service = new TotpService(
      mockPrisma,
      {} as unknown as RedisService,
      {} as unknown as AuditService,
      {} as unknown as TokenRotationService,
    );

    const [concurrent1, concurrent2] = await Promise.all([
      service.setupTotp(sysadminAuthUser),
      service.setupTotp(sysadminAuthUser),
    ]);
    expect(concurrent1.secret).toBe(concurrent2.secret);
    expect(upsertMock).toHaveBeenCalledTimes(1);

    const subsequent = await service.setupTotp(sysadminAuthUser);
    expect(subsequent.secret).toBe(concurrent1.secret);
    expect(upsertMock).toHaveBeenCalledTimes(1);
  });

  it('covers crypto.util non-hex key derivation and secret masking helpers', () => {
    const derived = deriveAes256Key('passphrase-material');
    expect(derived).toHaveLength(32);
    expect(maskSecretString('')).toBe('********');
    expect(maskSecretString('abcd')).toBe('********');
    expect(maskSecretString('super-secret-1234')).toBe('********1234');
    expect(
      maskSecretJson({ token: 'secret-9876', list: ['abcd', 42], flag: true }),
    ).toEqual({ token: '********9876', list: ['********', 42], flag: true });
  });

  it('covers TotpService error branches: user not found, already enabled, invalid format, setup required, invalid OTP, and verify TOTP not enabled', async () => {
    const meta = { ipAddress: '127.0.0.1', userAgent: 'Jest', deviceInfo: null };
    const findUnique = jest.fn();
    const mockPrisma = {
      user: { findUnique },
      totpSecret: { upsert: jest.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const mockRedis = { setNx: jest.fn().mockResolvedValue(true) } as unknown as RedisService;
    const mockAudit = { record: jest.fn().mockResolvedValue({}) } as unknown as AuditService;
    const mockRotation = {
      upgradeSessionAfter2fa: jest.fn().mockResolvedValue({ accessToken: 'ok' }),
    } as unknown as TokenRotationService;
    const service = new TotpService(mockPrisma, mockRedis, mockAudit, mockRotation);

    // setupTotp: user not found -> 401
    findUnique.mockResolvedValueOnce(null);
    await expect(service.setupTotp(sysadminAuthUser)).rejects.toThrow(UnauthorizedException);

    // setupTotp: already enabled without tfaVerified -> 403
    findUnique.mockResolvedValueOnce({
      id: sysadminAuthUser.sub,
      email: sysadminAuthUser.email,
      totpEnabled: true,
      totpSecret: null,
    });
    await expect(service.setupTotp(sysadminAuthUser)).rejects.toThrow(ForbiddenException);

    // enableTotp: invalid format -> 400
    await expect(service.enableTotp(sysadminAuthUser, 'abc', meta)).rejects.toThrow(
      BadRequestException,
    );

    // enableTotp: missing setup -> 400
    findUnique.mockResolvedValueOnce(null);
    await expect(service.enableTotp(sysadminAuthUser, '123456', meta)).rejects.toThrow(
      BadRequestException,
    );

    // Fix clock and derive a deterministic invalid OTP guaranteed outside the ±1 step window
    const fixedNowMs = Date.UTC(2026, 0, 1, 0, 0, 15);
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(fixedNowMs);
    try {
      const testSecret = 'JBSWY3DPEHPK3PXP';
      const validWindowCodes = new Set<string>();
      for (const offsetMs of [-30_000, 0, 30_000]) {
        nowSpy.mockReturnValue(fixedNowMs + offsetMs);
        validWindowCodes.add(service.generateValidCodeForSecret(testSecret));
      }
      nowSpy.mockReturnValue(fixedNowMs);
      const invalidOtp = ['000000', '111111', '222222', '333333'].find(
        (candidate) => !validWindowCodes.has(candidate),
      )!;
      const validOtp = service.generateValidCodeForSecret(testSecret);

      // enableTotp: invalid OTP code -> 400
      const enc = encryptAes256Gcm(testSecret, encKey);
      findUnique.mockResolvedValueOnce({
        id: sysadminAuthUser.sub,
        email: sysadminAuthUser.email,
        role: PrismaGlobalRole.SYSADMIN,
        totpEnabled: false,
        totpSecret: {
          encryptedSecret: enc.ciphertext,
          iv: enc.iv,
          authTag: enc.authTag,
          recoveryCodesHash: [],
          verifiedAt: null,
        },
        oauthAccounts: [],
      });
      await expect(service.enableTotp(sysadminAuthUser, invalidOtp, meta)).rejects.toThrow(
        BadRequestException,
      );

      // verifyTotpOrRecoveryCode: not enabled -> 400
      findUnique.mockResolvedValueOnce({
        id: sysadminAuthUser.sub,
        totpEnabled: false,
        totpSecret: null,
      });
      await expect(service.verifyTotpOrRecoveryCode(sysadminAuthUser, '123456', meta)).rejects.toThrow(
        BadRequestException,
      );

      // verifyTotpOrRecoveryCode: invalid 6-digit OTP -> 401
      findUnique.mockResolvedValueOnce({
        id: sysadminAuthUser.sub,
        role: PrismaGlobalRole.SYSADMIN,
        totpEnabled: true,
        totpSecret: {
          encryptedSecret: enc.ciphertext,
          iv: enc.iv,
          authTag: enc.authTag,
          recoveryCodesHash: [],
          verifiedAt: new Date(fixedNowMs),
        },
        oauthAccounts: [],
      });
      await expect(service.verifyTotpOrRecoveryCode(sysadminAuthUser, invalidOtp, meta)).rejects.toThrow(
        UnauthorizedException,
      );

      // verifyTotpOrRecoveryCode: valid 6-digit OTP -> upgrades session
      findUnique.mockResolvedValueOnce({
        id: sysadminAuthUser.sub,
        role: PrismaGlobalRole.SYSADMIN,
        totpEnabled: true,
        totpSecret: {
          encryptedSecret: enc.ciphertext,
          iv: enc.iv,
          authTag: enc.authTag,
          recoveryCodesHash: [],
          verifiedAt: new Date(fixedNowMs),
        },
        oauthAccounts: [],
      });
      await expect(
        service.verifyTotpOrRecoveryCode(sysadminAuthUser, validOtp, meta),
      ).resolves.toEqual({ accessToken: 'ok' });
    } finally {
      nowSpy.mockRestore();
    }
  });
});
