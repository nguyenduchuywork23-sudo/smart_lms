import * as crypto from 'crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OAuthAccount, User, UserStatus as PrismaUserStatus } from '@prisma/client';
import {
  AUTH_ACCESS_MAX_AGE_SEC,
  AUTH_REFRESH_MAX_AGE_SEC,
  AuthChallenge,
  AuthTokenScope,
  GlobalRole,
  JwtAccessPayload,
  OAuthProvider,
  UserStatus,
} from '@smart-lms/shared';
import { AuditService, generateRandomHex, RedisService, sha256Hex } from '../../common';
import { PrismaService } from '../../prisma';
import { AuthUserProfileDto } from './dto/auth.dto';

export interface RequestClientMeta {
  ipAddress: string | null;
  userAgent: string | null;
  deviceInfo: string | null;
}

export interface IssuedSessionBundle {
  challenge: AuthChallenge;
  accessToken: string;
  preAuthToken?: string;
  refreshTokenCookie: string;
  sessionId: string;
  jti: string;
  expiresIn: number;
  user: AuthUserProfileDto;
}

interface CachedRefreshSessionState {
  userId: string;
  familyId: string;
  tokenHash: string;
  tfaVerified: boolean;
  scope: AuthTokenScope;
  lastJti: string;
  exp: number;
}

export type UserWithOAuth = User & {
  oauthAccounts: OAuthAccount[];
};

export function summarizeDeviceFromUserAgent(userAgent: string | null): string | null {
  if (!userAgent) {
    return null;
  }
  const browser = userAgent.includes('Edg/')
    ? 'Edge'
    : userAgent.includes('Chrome/')
      ? 'Chrome'
      : userAgent.includes('Firefox/')
        ? 'Firefox'
        : userAgent.includes('Safari/')
          ? 'Safari'
          : userAgent.includes('Playwright')
            ? 'Playwright'
            : 'Browser/API Client';
  const os = userAgent.includes('Windows')
    ? 'Windows'
    : userAgent.includes('Mac OS')
      ? 'macOS'
      : userAgent.includes('Linux')
        ? 'Linux'
        : userAgent.includes('Android')
          ? 'Android'
          : userAgent.includes('iPhone') || userAgent.includes('iPad')
            ? 'iOS'
            : 'Unknown OS';
  return `${browser} on ${os}`.slice(0, 255);
}

export function serializeAuthUserProfile(
  user: UserWithOAuth,
  tfaVerified: boolean,
): AuthUserProfileDto {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    institutionalCode: user.institutionalCode,
    giteaUsername: user.giteaUsername,
    role: user.role as GlobalRole,
    status: user.status as UserStatus,
    totpEnabled: user.totpEnabled,
    tfaVerified,
    hasPassword: Boolean(user.passwordHash),
    linkedProviders: user.oauthAccounts.map((acc) => ({
      provider: acc.provider as OAuthProvider,
      providerEmail: acc.providerEmail,
      linkedAt: acc.createdAt.toISOString(),
    })),
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
  };
}

@Injectable()
export class TokenRotationService {
  private readonly refreshTtlSec: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
  ) {
    const parsed = Number(process.env.REFRESH_TOKEN_TTL_SECONDS ?? AUTH_REFRESH_MAX_AGE_SEC);
    this.refreshTtlSec = Number.isFinite(parsed) && parsed > 0 ? parsed : AUTH_REFRESH_MAX_AGE_SEC;
  }

  determineLoginGate(user: { role: string; totpEnabled: boolean }): {
    challenge: AuthChallenge;
    tfaVerified: boolean;
    scope: AuthTokenScope;
  } {
    const isPrivileged = user.role === GlobalRole.SYSADMIN || user.role === GlobalRole.ADMIN;
    if (isPrivileged && !user.totpEnabled) {
      return {
        challenge: AuthChallenge.TFA_SETUP_REQUIRED,
        tfaVerified: false,
        scope: AuthTokenScope.TFA_SETUP,
      };
    }
    if (user.totpEnabled) {
      return {
        challenge: AuthChallenge.TFA_VERIFY_REQUIRED,
        tfaVerified: false,
        scope: AuthTokenScope.TFA_VERIFY,
      };
    }
    return {
      challenge: AuthChallenge.NONE,
      tfaVerified: false,
      scope: AuthTokenScope.FULL,
    };
  }

  async issueNewSession(
    user: UserWithOAuth,
    meta: RequestClientMeta,
    overrideAuth?: {
      tfaVerified: boolean;
      scope: AuthTokenScope;
      challenge: AuthChallenge;
      tokenFamilyId?: string;
    },
  ): Promise<IssuedSessionBundle> {
    const gate = overrideAuth ?? this.determineLoginGate(user);
    const sessionId = crypto.randomUUID();
    const familyId = overrideAuth?.tokenFamilyId ?? crypto.randomUUID();
    const rawSecret = generateRandomHex(32);
    const tokenHash = sha256Hex(rawSecret);
    const expiresAt = new Date(Date.now() + this.refreshTtlSec * 1000);
    const jti = crypto.randomUUID();

    await this.prisma.refreshTokenSession.create({
      data: {
        id: sessionId,
        userId: user.id,
        tokenFamilyId: familyId,
        tokenHash,
        deviceInfo: meta.deviceInfo ?? summarizeDeviceFromUserAgent(meta.userAgent),
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent ? meta.userAgent.slice(0, 512) : null,
        expiresAt,
      },
    });

    const accessToken = await this.signAccessToken({
      sub: user.id,
      email: user.email,
      role: user.role as GlobalRole,
      tfaEnabled: user.totpEnabled,
      tfaVerified: gate.tfaVerified,
      sessionId,
      jti,
      scope: gate.scope,
    });

    const cachePayload: CachedRefreshSessionState = {
      userId: user.id,
      familyId,
      tokenHash,
      tfaVerified: gate.tfaVerified,
      scope: gate.scope,
      lastJti: jti,
      exp: Math.floor(expiresAt.getTime() / 1000),
    };

    await Promise.all([
      this.redisService.set(
        `rt:session:${sessionId}`,
        JSON.stringify(cachePayload),
        this.refreshTtlSec,
      ),
      this.redisService.saddWithTtl(`rt:user-jtis:${user.id}`, jti, AUTH_ACCESS_MAX_AGE_SEC),
    ]);

    return {
      challenge: gate.challenge,
      accessToken,
      ...(gate.challenge !== AuthChallenge.NONE ? { preAuthToken: accessToken } : {}),
      refreshTokenCookie: `${sessionId}.${rawSecret}`,
      sessionId,
      jti,
      expiresIn: AUTH_ACCESS_MAX_AGE_SEC,
      user: serializeAuthUserProfile(user, gate.tfaVerified),
    };
  }

  async rotateRefreshToken(
    rawCookieValue: string | undefined,
    meta: RequestClientMeta,
  ): Promise<IssuedSessionBundle> {
    if (!rawCookieValue || !rawCookieValue.includes('.')) {
      throw new UnauthorizedException({
        errorCode: 'REFRESH_TOKEN_MISSING',
        message: 'Valid refresh token cookie is required',
      });
    }

    const dotIdx = rawCookieValue.indexOf('.');
    const sessionId = rawCookieValue.slice(0, dotIdx).trim();
    const rawSecret = rawCookieValue.slice(dotIdx + 1).trim();

    if (!sessionId || !rawSecret) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_REFRESH_TOKEN_FORMAT',
        message: 'Refresh token cookie is malformed',
      });
    }

    const existingSession = await this.prisma.refreshTokenSession.findUnique({
      where: { id: sessionId },
      include: {
        user: {
          include: { oauthAccounts: true },
        },
      },
    });

    if (!existingSession) {
      throw new UnauthorizedException({
        errorCode: 'REFRESH_SESSION_NOT_FOUND',
        message: 'Refresh token session was not found',
      });
    }

    // REUSE DETECTION: If rotated/revoked refresh token is replayed, revoke the entire token family!
    if (existingSession.revokedAt !== null) {
      await this.revokeEntireTokenFamily(
        existingSession.tokenFamilyId,
        existingSession.userId,
        existingSession.user.role as GlobalRole,
        existingSession.id,
        meta,
      );
      throw new UnauthorizedException({
        errorCode: 'AUTH_REFRESH_TOKEN_REUSE_DETECTED',
        message:
          'AUTH_REFRESH_TOKEN_REUSE_DETECTED: Replayed refresh token detected; entire session family revoked',
      });
    }

    const presentedHash = sha256Hex(rawSecret);
    const hashBufferA = Buffer.from(presentedHash, 'utf8');
    const hashBufferB = Buffer.from(existingSession.tokenHash, 'utf8');
    const hashesMatch =
      hashBufferA.length === hashBufferB.length &&
      crypto.timingSafeEqual(hashBufferA, hashBufferB);

    if (!hashesMatch) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_REFRESH_TOKEN',
        message: 'Refresh token signature verification failed',
      });
    }

    if (existingSession.expiresAt.getTime() <= Date.now()) {
      await this.revokeSessionById(existingSession.id, 'EXPIRED');
      throw new UnauthorizedException({
        errorCode: 'REFRESH_TOKEN_EXPIRED',
        message: 'Refresh token session has expired',
      });
    }

    if (existingSession.user.status !== PrismaUserStatus.ACTIVE) {
      await this.revokeSessionById(existingSession.id, 'USER_NOT_ACTIVE');
      throw new UnauthorizedException({
        errorCode: 'ACCOUNT_LOCKED_OR_INACTIVE',
        message: 'User account is no longer active',
      });
    }

    const cachedRaw = await this.redisService.get(`rt:session:${existingSession.id}`);
    let preservedTfaVerified = false;
    let preservedScope: AuthTokenScope = AuthTokenScope.FULL;

    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as Partial<CachedRefreshSessionState>;
        preservedTfaVerified = Boolean(parsed.tfaVerified);
        if (
          parsed.scope === AuthTokenScope.FULL ||
          parsed.scope === AuthTokenScope.TFA_SETUP ||
          parsed.scope === AuthTokenScope.TFA_VERIFY
        ) {
          preservedScope = parsed.scope;
        }
      } catch {
        preservedTfaVerified = false;
      }
    } else {
      const gate = this.determineLoginGate(existingSession.user);
      preservedTfaVerified = gate.tfaVerified;
      preservedScope = gate.scope;
    }

    const challenge: AuthChallenge =
      preservedScope === AuthTokenScope.TFA_SETUP
        ? AuthChallenge.TFA_SETUP_REQUIRED
        : preservedScope === AuthTokenScope.TFA_VERIFY
          ? AuthChallenge.TFA_VERIFY_REQUIRED
          : AuthChallenge.NONE;

    const childSessionId = crypto.randomUUID();
    const childRawSecret = generateRandomHex(32);
    const childTokenHash = sha256Hex(childRawSecret);
    const childExpiresAt = new Date(Date.now() + this.refreshTtlSec * 1000);
    const childJti = crypto.randomUUID();

    await this.prisma.$transaction(async (tx) => {
      await tx.refreshTokenSession.create({
        data: {
          id: childSessionId,
          userId: existingSession.userId,
          tokenFamilyId: existingSession.tokenFamilyId,
          tokenHash: childTokenHash,
          deviceInfo:
            meta.deviceInfo ??
            existingSession.deviceInfo ??
            summarizeDeviceFromUserAgent(meta.userAgent),
          ipAddress: meta.ipAddress ?? existingSession.ipAddress,
          userAgent: meta.userAgent
            ? meta.userAgent.slice(0, 512)
            : existingSession.userAgent,
          expiresAt: childExpiresAt,
        },
      });

      await tx.refreshTokenSession.update({
        where: { id: existingSession.id },
        data: {
          revokedAt: new Date(),
          revokeReason: 'ROTATED',
          replacedBySessionId: childSessionId,
        },
      });
    });

    const accessToken = await this.signAccessToken({
      sub: existingSession.user.id,
      email: existingSession.user.email,
      role: existingSession.user.role as GlobalRole,
      tfaEnabled: existingSession.user.totpEnabled,
      tfaVerified: preservedTfaVerified,
      sessionId: childSessionId,
      jti: childJti,
      scope: preservedScope,
    });

    const childCache: CachedRefreshSessionState = {
      userId: existingSession.userId,
      familyId: existingSession.tokenFamilyId,
      tokenHash: childTokenHash,
      tfaVerified: preservedTfaVerified,
      scope: preservedScope,
      lastJti: childJti,
      exp: Math.floor(childExpiresAt.getTime() / 1000),
    };

    await Promise.all([
      this.redisService.del(`rt:session:${existingSession.id}`),
      this.redisService.set(
        `rt:session:${childSessionId}`,
        JSON.stringify(childCache),
        this.refreshTtlSec,
      ),
      this.redisService.saddWithTtl(
        `rt:user-jtis:${existingSession.userId}`,
        childJti,
        AUTH_ACCESS_MAX_AGE_SEC,
      ),
    ]);

    return {
      challenge,
      accessToken,
      ...(challenge !== AuthChallenge.NONE ? { preAuthToken: accessToken } : {}),
      refreshTokenCookie: `${childSessionId}.${childRawSecret}`,
      sessionId: childSessionId,
      jti: childJti,
      expiresIn: AUTH_ACCESS_MAX_AGE_SEC,
      user: serializeAuthUserProfile(existingSession.user, preservedTfaVerified),
    };
  }

  async upgradeSessionAfter2fa(
    user: UserWithOAuth,
    previousSessionId: string,
    previousJti: string,
    meta: RequestClientMeta,
  ): Promise<IssuedSessionBundle> {
    const prevSession = await this.prisma.refreshTokenSession.findUnique({
      where: { id: previousSessionId },
      select: { id: true, tokenFamilyId: true, revokedAt: true },
    });

    if (prevSession && prevSession.revokedAt === null) {
      await this.prisma.refreshTokenSession.update({
        where: { id: prevSession.id },
        data: {
          revokedAt: new Date(),
          revokeReason: 'UPGRADED_2FA',
        },
      });
      await this.redisService.del(`rt:session:${prevSession.id}`);
    }

    await this.blacklistJti(previousJti);

    return this.issueNewSession(user, meta, {
      tfaVerified: true,
      scope: AuthTokenScope.FULL,
      challenge: AuthChallenge.NONE,
      tokenFamilyId: prevSession?.tokenFamilyId,
    });
  }

  async revokeEntireTokenFamily(
    tokenFamilyId: string,
    userId: string,
    userRole: GlobalRole,
    replayedSessionId: string,
    meta: RequestClientMeta,
  ): Promise<void> {
    const familySessions = await this.prisma.refreshTokenSession.findMany({
      where: { tokenFamilyId },
      select: { id: true, revokedAt: true },
    });

    const now = new Date();
    await this.prisma.refreshTokenSession.updateMany({
      where: {
        tokenFamilyId,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
        revokeReason: 'TOKEN_FAMILY_REUSE_DETECTED',
      },
    });

    const redisCacheKeys = familySessions.map((s) => `rt:session:${s.id}`);
    if (redisCacheKeys.length > 0) {
      await this.redisService.del(...redisCacheKeys);
    }

    await Promise.all(
      familySessions.map((s) =>
        this.redisService.set(`rt:revoked-session:${s.id}`, '1', AUTH_ACCESS_MAX_AGE_SEC),
      ),
    );

    await this.auditService.record({
      actorId: userId,
      actorRole: userRole,
      action: 'AUTH_REFRESH_TOKEN_REUSE_DETECTED',
      targetEntity: 'RefreshTokenSession',
      targetId: tokenFamilyId,
      afterJson: {
        severity: 'HIGH_SEVERITY',
        replayedSessionId,
        revokedFamilySessionsCount: familySessions.length,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  }

  async revokeSessionById(sessionId: string, reason: string): Promise<void> {
    await this.prisma.refreshTokenSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: {
        revokedAt: new Date(),
        revokeReason: reason,
      },
    });
    await Promise.all([
      this.redisService.del(`rt:session:${sessionId}`),
      this.redisService.set(`rt:revoked-session:${sessionId}`, '1', AUTH_ACCESS_MAX_AGE_SEC),
    ]);
  }

  async revokeAllUserSessions(userId: string, reason: string, blockUserTokenFlag = false): Promise<number> {
    const activeSessions = await this.prisma.refreshTokenSession.findMany({
      where: { userId, revokedAt: null },
      select: { id: true },
    });

    const res = await this.prisma.refreshTokenSession.updateMany({
      where: { userId, revokedAt: null },
      data: {
        revokedAt: new Date(),
        revokeReason: reason,
      },
    });

    const activeJtis = await this.redisService.smembers(`rt:user-jtis:${userId}`);

    const tasks: Array<Promise<unknown>> = [];
    if (activeSessions.length > 0) {
      tasks.push(this.redisService.del(...activeSessions.map((s) => `rt:session:${s.id}`)));
      for (const s of activeSessions) {
        tasks.push(
          this.redisService.set(`rt:revoked-session:${s.id}`, '1', AUTH_ACCESS_MAX_AGE_SEC),
        );
      }
    }
    for (const jti of activeJtis) {
      tasks.push(this.redisService.set(`rt:revoked-jti:${jti}`, '1', AUTH_ACCESS_MAX_AGE_SEC));
    }
    tasks.push(this.redisService.del(`rt:user-jtis:${userId}`));
    if (blockUserTokenFlag) {
      tasks.push(this.redisService.set(`rt:user-blocked:${userId}`, '1', this.refreshTtlSec));
    }
    await Promise.all(tasks);

    return res.count;
  }

  async unblockUserTokens(userId: string): Promise<void> {
    await this.redisService.del(`rt:user-blocked:${userId}`);
  }

  async blacklistJti(jti: string, ttlSeconds = AUTH_ACCESS_MAX_AGE_SEC): Promise<void> {
    if (!jti) {
      return;
    }
    await this.redisService.set(`rt:revoked-jti:${jti}`, '1', ttlSeconds);
  }

  private async signAccessToken(payload: JwtAccessPayload): Promise<string> {
    const secret =
      process.env.JWT_SECRET ?? 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure';
    return this.jwtService.signAsync(payload, {
      secret,
      expiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
    });
  }
}
