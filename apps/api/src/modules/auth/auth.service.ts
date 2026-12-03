import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { UserStatus as PrismaUserStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuthChallenge, GlobalRole } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser } from '../../common';
import { PrismaService } from '../../prisma';
import { AuthUserProfileDto, LoginRequestDto, LogoutResponseDto } from './dto/auth.dto';
import {
  IssuedSessionBundle,
  RequestClientMeta,
  serializeAuthUserProfile,
  TokenRotationService,
} from './token-rotation.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenRotationService: TokenRotationService,
    private readonly auditService: AuditService,
  ) {}

  async loginWithCredentials(
    dto: LoginRequestDto,
    meta: RequestClientMeta,
  ): Promise<IssuedSessionBundle> {
    const normalizedEmail = dto.email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: { oauthAccounts: true },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    const validPassword = await bcrypt.compare(dto.password, user.passwordHash);
    if (!validPassword) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    if (user.status !== PrismaUserStatus.ACTIVE) {
      throw new ForbiddenException({
        errorCode: 'ACCOUNT_NOT_ACTIVE',
        message: `Account is currently ${user.status}`,
      });
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
      include: { oauthAccounts: true },
    });

    const bundle = await this.tokenRotationService.issueNewSession(updatedUser, meta);

    await this.auditService.record({
      actorId: updatedUser.id,
      actorRole: updatedUser.role as GlobalRole,
      action:
        bundle.challenge === AuthChallenge.NONE
          ? 'AUTH_LOGIN_SUCCESS'
          : 'AUTH_LOGIN_2FA_CHALLENGE',
      targetEntity: 'User',
      targetId: updatedUser.id,
      afterJson: {
        challenge: bundle.challenge,
        sessionId: bundle.sessionId,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return bundle;
  }

  async logout(
    currentUser: AuthenticatedUser,
    rawRefreshCookie: string | undefined,
    meta: RequestClientMeta,
  ): Promise<LogoutResponseDto> {
    await this.tokenRotationService.blacklistJti(currentUser.jti);
    await this.tokenRotationService.revokeSessionById(currentUser.sessionId, 'USER_LOGOUT');

    if (rawRefreshCookie && rawRefreshCookie.includes('.')) {
      const cookieSessionId = rawRefreshCookie.split('.')[0]?.trim();
      if (cookieSessionId && cookieSessionId !== currentUser.sessionId) {
        await this.tokenRotationService.revokeSessionById(cookieSessionId, 'USER_LOGOUT');
      }
    }

    await this.auditService.record({
      actorId: currentUser.sub,
      actorRole: currentUser.role,
      action: 'AUTH_LOGOUT',
      targetEntity: 'RefreshTokenSession',
      targetId: currentUser.sessionId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { loggedOut: true };
  }

  async getMe(currentUser: AuthenticatedUser): Promise<AuthUserProfileDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      include: { oauthAccounts: true },
    });

    if (!user) {
      throw new NotFoundException({
        errorCode: 'USER_NOT_FOUND',
        message: 'Authenticated user record was not found',
      });
    }

    return serializeAuthUserProfile(user, currentUser.tfaVerified);
  }
}
