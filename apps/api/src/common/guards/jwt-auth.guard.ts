import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  AUTH_ACCESS_COOKIE_NAME,
  AuthTokenScope,
  GlobalRole,
  JwtAccessPayload,
} from '@smart-lms/shared';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  AuthenticatedRequest,
  AuthenticatedUser,
} from '../interfaces/authenticated-request.interface';
import { RedisService } from '../services/redis.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly redisService: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractToken(request);

    if (isPublic) {
      if (token) {
        const optionalUser = await this.tryVerifyToken(token);
        if (optionalUser) {
          request.user = optionalUser;
        }
      }
      return true;
    }

    if (!token) {
      throw new UnauthorizedException({
        errorCode: 'AUTH_TOKEN_MISSING',
        message: 'Authentication access token is required',
      });
    }

    const user = await this.verifyRequiredToken(token);
    request.user = user;
    return true;
  }

  private extractToken(request: AuthenticatedRequest): string | null {
    const authHeader = request.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const bearer = authHeader.slice(7).trim();
      if (bearer.length > 0) {
        return bearer;
      }
    }

    const cookieToken = request.cookies?.[AUTH_ACCESS_COOKIE_NAME];
    if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
      return cookieToken.trim();
    }

    return null;
  }

  private async tryVerifyToken(token: string): Promise<AuthenticatedUser | null> {
    try {
      return await this.verifyRequiredToken(token);
    } catch {
      return null;
    }
  }

  private async verifyRequiredToken(token: string): Promise<AuthenticatedUser> {
    const primarySecret =
      process.env.JWT_SECRET ?? 'smart_lms_jwt_access_secret_key_2026_min_32_chars_secure';
    const preAuthSecret = process.env.JWT_PRE_AUTH_SECRET;

    let payload: JwtAccessPayload | null = null;

    try {
      payload = await this.jwtService.verifyAsync<JwtAccessPayload>(token, {
        secret: primarySecret,
      });
    } catch {
      if (preAuthSecret && preAuthSecret !== primarySecret) {
        try {
          payload = await this.jwtService.verifyAsync<JwtAccessPayload>(token, {
            secret: preAuthSecret,
          });
        } catch {
          payload = null;
        }
      }
    }

    if (
      !payload ||
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.role !== 'string' ||
      typeof payload.jti !== 'string' ||
      typeof payload.sessionId !== 'string'
    ) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_OR_EXPIRED_TOKEN',
        message: 'Access token is invalid or expired',
      });
    }

    const [revokedJti, revokedSession, blockedUser] = await this.redisService.mget(
      `rt:revoked-jti:${payload.jti}`,
      `rt:revoked-session:${payload.sessionId}`,
      `rt:user-blocked:${payload.sub}`,
    );

    if (revokedJti === '1' || revokedSession === '1' || blockedUser === '1') {
      throw new UnauthorizedException({
        errorCode: 'TOKEN_REVOKED',
        message: 'Session or user account has been revoked or locked',
      });
    }

    return {
      id: payload.sub,
      sub: payload.sub,
      email: payload.email,
      role: payload.role as GlobalRole,
      tfaEnabled: Boolean(payload.tfaEnabled),
      tfaVerified: Boolean(payload.tfaVerified),
      sessionId: payload.sessionId,
      jti: payload.jti,
      scope: payload.scope ?? AuthTokenScope.FULL,
      iat: payload.iat,
      exp: payload.exp,
    };
  }
}
