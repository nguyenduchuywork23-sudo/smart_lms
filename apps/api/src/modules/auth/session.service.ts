import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { GlobalRole } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser } from '../../common';
import { PrismaService } from '../../prisma';
import { DeviceSessionItemDto, RevokeSessionResponseDto } from './dto/auth.dto';
import { RequestClientMeta, TokenRotationService } from './token-rotation.service';

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenRotationService: TokenRotationService,
    private readonly auditService: AuditService,
  ) {}

  async listActiveSessions(currentUser: AuthenticatedUser): Promise<DeviceSessionItemDto[]> {
    const now = new Date();
    const sessions = await this.prisma.refreshTokenSession.findMany({
      where: {
        userId: currentUser.sub,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return sessions.map((session) => ({
      id: session.id,
      deviceInfo: session.deviceInfo,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      isCurrent: session.id === currentUser.sessionId,
    }));
  }

  async revokeDeviceSession(
    currentUser: AuthenticatedUser,
    targetSessionId: string,
    meta: RequestClientMeta,
  ): Promise<RevokeSessionResponseDto> {
    const session = await this.prisma.refreshTokenSession.findUnique({
      where: { id: targetSessionId },
    });

    if (!session) {
      throw new NotFoundException({
        errorCode: 'SESSION_NOT_FOUND',
        message: 'Device session was not found',
      });
    }

    if (session.userId !== currentUser.sub) {
      throw new ForbiddenException({
        errorCode: 'SESSION_OWNERSHIP_FORBIDDEN',
        message: 'You are not permitted to revoke another user’s device session',
      });
    }

    await this.tokenRotationService.revokeSessionById(
      session.id,
      'REMOTE_DEVICE_REVOCATION',
    );

    await this.auditService.record({
      actorId: currentUser.sub,
      actorRole: currentUser.role as GlobalRole,
      action: 'AUTH_DEVICE_SESSION_REVOKED',
      targetEntity: 'RefreshTokenSession',
      targetId: session.id,
      afterJson: {
        deviceInfo: session.deviceInfo,
        revokedCurrentSession: session.id === currentUser.sessionId,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      revoked: true,
      sessionId: session.id,
    };
  }
}
