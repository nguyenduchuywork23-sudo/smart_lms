import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { GlobalRole } from '@smart-lms/shared';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AuthenticatedRequest } from '../interfaces/authenticated-request.interface';
import { RedisService } from '../services/redis.service';

@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly redisService: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0] ?? '';

    if (
      path === '/api/v1/health' ||
      path === '/api/v1/system/public-status' ||
      path === '/api/v1/auth/login' ||
      path === '/api/v1/auth/logout'
    ) {
      return true;
    }

    if (request.user?.role === GlobalRole.SYSADMIN) {
      return true;
    }

    const maintenanceFlag = await this.redisService.get('sys:maintenance');
    if (maintenanceFlag === '1') {
      throw new ServiceUnavailableException({
        errorCode: 'SYSTEM_UNDER_MAINTENANCE',
        message: 'SYSTEM_UNDER_MAINTENANCE: Platform is currently undergoing emergency maintenance',
      });
    }

    return true;
  }
}
