import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthTokenScope, GlobalRole } from '@smart-lms/shared';
import { ALLOW_PRE_2FA_KEY } from '../decorators/allow-pre-2fa.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { AuthenticatedRequest } from '../interfaces/authenticated-request.interface';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      throw new UnauthorizedException({
        errorCode: 'UNAUTHORIZED',
        message: 'Authenticated session required',
      });
    }

    const path = (request.originalUrl ?? request.url ?? '').split('?')[0] ?? '';

    // Strict non-interference guardrail: SYSADMIN can never access curriculum, grading, or academic admin routes
    if (
      user.role === GlobalRole.SYSADMIN &&
      (path.startsWith('/api/v1/sections') || path.startsWith('/api/v1/admin'))
    ) {
      throw new ForbiddenException({
        errorCode: 'SYSADMIN_ACADEMIC_NON_INTERFERENCE',
        message:
          'SYSADMIN is strictly forbidden from curriculum, grading, and enrollment endpoints',
      });
    }

    const allowPre2faDecorator = this.reflector.getAllAndOverride<boolean>(ALLOW_PRE_2FA_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const isPre2faExemptPath =
      allowPre2faDecorator === true ||
      path.startsWith('/api/v1/auth/2fa/') ||
      path === '/api/v1/auth/logout' ||
      path === '/api/v1/auth/me';

    if (!isPre2faExemptPath) {
      const isPrivilegedRole =
        user.role === GlobalRole.SYSADMIN || user.role === GlobalRole.ADMIN;

      if (isPrivilegedRole && user.tfaVerified !== true) {
        throw new ForbiddenException({
          errorCode: 'TOTP_2FA_VERIFICATION_REQUIRED',
          message: 'TOTP_2FA_VERIFICATION_REQUIRED: Privileged role requires verified TOTP 2FA',
        });
      }

      if (
        user.scope === AuthTokenScope.TFA_SETUP ||
        user.scope === AuthTokenScope.TFA_VERIFY ||
        (user.tfaEnabled === true && user.tfaVerified !== true)
      ) {
        throw new ForbiddenException({
          errorCode: 'TOTP_2FA_VERIFICATION_REQUIRED',
          message: 'TOTP_2FA_VERIFICATION_REQUIRED: Complete two-factor verification to continue',
        });
      }
    }

    const allowedRoles = this.reflector.getAllAndOverride<GlobalRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
      throw new ForbiddenException({
        errorCode: 'INSUFFICIENT_ROLE_PERMISSIONS',
        message: `Role ${user.role} is not permitted to access this resource`,
      });
    }

    return true;
  }
}
