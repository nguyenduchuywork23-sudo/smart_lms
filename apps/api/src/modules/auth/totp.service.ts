import * as crypto from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { authenticator } from 'otplib';
import * as QRCode from 'qrcode';
import { GlobalRole } from '@smart-lms/shared';
import {
  AuditService,
  AuthenticatedUser,
  decryptAes256Gcm,
  encryptAes256Gcm,
  RedisService,
  sha256Hex,
} from '../../common';
import { PrismaService } from '../../prisma';
import { TotpSetupResponseDto } from './dto/auth.dto';
import {
  IssuedSessionBundle,
  RequestClientMeta,
  TokenRotationService,
} from './token-rotation.service';

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeRecoveryCode(rawCode: string): string {
  return rawCode.replace(/[-\s]/g, '').toUpperCase();
}

export function generatePlaintextRecoveryCodes(count = 10): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    const bytes = crypto.randomBytes(10);
    let chars = '';
    for (let i = 0; i < 10; i++) {
      const idx = (bytes[i] ?? 0) % RECOVERY_ALPHABET.length;
      chars += RECOVERY_ALPHABET[idx];
    }
    codes.add(`${chars.slice(0, 5)}-${chars.slice(5, 10)}`);
  }
  return Array.from(codes);
}

@Injectable()
export class TotpService {
  private readonly totp = authenticator.clone({
    digits: 6,
    step: 30,
    window: 1,
  });

  private readonly inflightSetupByUser = new Map<string, Promise<TotpSetupResponseDto>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly tokenRotationService: TokenRotationService,
  ) {}

  private getEncryptionKey(): string {
    return (
      process.env.TOTP_ENCRYPTION_KEY ??
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    );
  }

  private getIssuer(): string {
    return process.env.TOTP_ISSUER ?? 'SmartLMS';
  }

  generateValidCodeForSecret(secret: string): string {
    return this.totp.generate(secret);
  }

  async setupTotp(currentUser: AuthenticatedUser): Promise<TotpSetupResponseDto> {
    const existingInflight = this.inflightSetupByUser.get(currentUser.sub);
    if (existingInflight) {
      return existingInflight;
    }

    const promise = this.executeSetupTotp(currentUser).finally(() => {
      this.inflightSetupByUser.delete(currentUser.sub);
    });
    this.inflightSetupByUser.set(currentUser.sub, promise);
    return promise;
  }

  private async executeSetupTotp(currentUser: AuthenticatedUser): Promise<TotpSetupResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      include: { totpSecret: true },
    });

    if (!user) {
      throw new UnauthorizedException({
        errorCode: 'USER_NOT_FOUND',
        message: 'Authenticated user record was not found',
      });
    }

    if (user.totpEnabled && currentUser.tfaVerified !== true) {
      throw new ForbiddenException({
        errorCode: 'TOTP_ALREADY_ENABLED',
        message: 'TOTP 2FA is already enabled; verify existing 2FA before reconfiguring',
      });
    }

    const issuer = this.getIssuer();

    if (!user.totpEnabled && user.totpSecret && user.totpSecret.verifiedAt === null) {
      try {
        const existingSecret = decryptAes256Gcm(
          {
            ciphertext: user.totpSecret.encryptedSecret,
            iv: user.totpSecret.iv,
            authTag: user.totpSecret.authTag,
          },
          this.getEncryptionKey(),
        );
        if (existingSecret && existingSecret.trim().length > 0) {
          const otpauthUrl = this.totp.keyuri(user.email, issuer, existingSecret);
          const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl);
          return {
            secret: existingSecret,
            otpauthUrl,
            qrCodeDataUrl,
            issuer,
            accountName: user.email,
          };
        }
      } catch {
        // Fall through and rotate secret if stored unverified ciphertext cannot be decrypted
      }
    }

    const secret = this.totp.generateSecret(20);
    const encrypted = encryptAes256Gcm(secret, this.getEncryptionKey());
    const otpauthUrl = this.totp.keyuri(user.email, issuer, secret);
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl);

    await this.prisma.totpSecret.upsert({
      where: { userId: user.id },
      update: {
        encryptedSecret: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        verifiedAt: null,
      },
      create: {
        userId: user.id,
        encryptedSecret: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        recoveryCodesHash: [],
        verifiedAt: null,
      },
    });

    return {
      secret,
      otpauthUrl,
      qrCodeDataUrl,
      issuer,
      accountName: user.email,
    };
  }

  async enableTotp(
    currentUser: AuthenticatedUser,
    code: string,
    meta: RequestClientMeta,
  ): Promise<{
    bundle: IssuedSessionBundle;
    recoveryCodes: string[];
  }> {
    const trimmed = code.trim();
    if (!/^\d{6}$/.test(trimmed)) {
      throw new BadRequestException({
        errorCode: 'INVALID_TOTP_FORMAT',
        message: 'TOTP code must be a 6-digit numeric string',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      include: {
        totpSecret: true,
        oauthAccounts: true,
      },
    });

    if (!user || !user.totpSecret) {
      throw new BadRequestException({
        errorCode: 'TOTP_SETUP_REQUIRED',
        message: 'Call POST /api/v1/auth/2fa/setup before enabling TOTP 2FA',
      });
    }

    const plaintextSecret = decryptAes256Gcm(
      {
        ciphertext: user.totpSecret.encryptedSecret,
        iv: user.totpSecret.iv,
        authTag: user.totpSecret.authTag,
      },
      this.getEncryptionKey(),
    );

    const delta = this.totp.checkDelta(trimmed, plaintextSecret);
    if (delta === null) {
      throw new BadRequestException({
        errorCode: 'INVALID_TOTP_CODE',
        message: 'Provided 6-digit TOTP code is invalid or expired',
      });
    }

    await this.acquireTotpReplayLock(user.id, trimmed);

    const recoveryCodes = generatePlaintextRecoveryCodes(10);
    const recoveryCodesHash = recoveryCodes.map((rc) => sha256Hex(normalizeRecoveryCode(rc)));

    const updatedUser = await this.prisma.$transaction(async (tx) => {
      await tx.totpSecret.update({
        where: { userId: user.id },
        data: {
          recoveryCodesHash,
          verifiedAt: new Date(),
        },
      });

      const usr = await tx.user.update({
        where: { id: user.id },
        data: { totpEnabled: true },
        include: { oauthAccounts: true },
      });

      await this.auditService.record(
        {
          actorId: user.id,
          actorRole: user.role as GlobalRole,
          action: 'AUTH_2FA_ENABLED',
          targetEntity: 'User',
          targetId: user.id,
          beforeJson: { totpEnabled: user.totpEnabled },
          afterJson: { totpEnabled: true, recoveryCodesGenerated: recoveryCodes.length },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return usr;
    });

    const bundle = await this.tokenRotationService.upgradeSessionAfter2fa(
      updatedUser,
      currentUser.sessionId,
      currentUser.jti,
      meta,
    );

    return {
      bundle,
      recoveryCodes,
    };
  }

  async verifyTotpOrRecoveryCode(
    currentUser: AuthenticatedUser,
    code: string,
    meta: RequestClientMeta,
  ): Promise<IssuedSessionBundle> {
    const trimmed = code.trim();
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      include: {
        totpSecret: true,
        oauthAccounts: true,
      },
    });

    if (!user || !user.totpEnabled || !user.totpSecret) {
      throw new BadRequestException({
        errorCode: 'TOTP_NOT_ENABLED',
        message: 'Two-factor authentication is not enabled for this account',
      });
    }

    if (/^\d{6}$/.test(trimmed)) {
      const plaintextSecret = decryptAes256Gcm(
        {
          ciphertext: user.totpSecret.encryptedSecret,
          iv: user.totpSecret.iv,
          authTag: user.totpSecret.authTag,
        },
        this.getEncryptionKey(),
      );

      const delta = this.totp.checkDelta(trimmed, plaintextSecret);
      if (delta === null) {
        throw new UnauthorizedException({
          errorCode: 'INVALID_TOTP_CODE',
          message: 'Invalid or expired 6-digit TOTP verification code',
        });
      }

      await this.acquireTotpReplayLock(user.id, trimmed);

      await this.auditService.record({
        actorId: user.id,
        actorRole: user.role as GlobalRole,
        action: 'AUTH_2FA_VERIFIED',
        targetEntity: 'User',
        targetId: user.id,
        afterJson: { method: 'TOTP' },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    } else {
      const normalized = normalizeRecoveryCode(trimmed);
      const candidateHash = sha256Hex(normalized);
      const existingHashes = user.totpSecret.recoveryCodesHash;

      if (!existingHashes.includes(candidateHash)) {
        throw new UnauthorizedException({
          errorCode: 'INVALID_RECOVERY_CODE',
          message: 'Invalid or already used recovery code',
        });
      }

      const remainingHashes = existingHashes.filter((h) => h !== candidateHash);

      await this.prisma.$transaction(async (tx) => {
        await tx.totpSecret.update({
          where: { userId: user.id },
          data: {
            recoveryCodesHash: remainingHashes,
          },
        });

        await this.auditService.record(
          {
            actorId: user.id,
            actorRole: user.role as GlobalRole,
            action: 'AUTH_2FA_RECOVERY_CODE_USED',
            targetEntity: 'User',
            targetId: user.id,
            afterJson: {
              method: 'RECOVERY_CODE',
              remainingRecoveryCodes: remainingHashes.length,
            },
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
          },
          tx,
        );
      });
    }

    return this.tokenRotationService.upgradeSessionAfter2fa(
      user,
      currentUser.sessionId,
      currentUser.jti,
      meta,
    );
  }

  private async acquireTotpReplayLock(userId: string, otpCode: string): Promise<void> {
    const replayKey = `totp:replay:${userId}:${otpCode}`;
    const acquired = await this.redisService.setNx(replayKey, '1', 60);
    if (!acquired) {
      throw new UnauthorizedException({
        errorCode: 'TOTP_CODE_REPLAY_DETECTED',
        message: 'TOTP_CODE_REPLAY_DETECTED: This OTP code was already used within the 30s window',
      });
    }
  }
}
