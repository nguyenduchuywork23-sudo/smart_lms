import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, tap } from 'rxjs';
import { AUDIT_ACTION_KEY, AuditActionMetadata } from '../decorators/audit-action.decorator';
import { AuthenticatedRequest } from '../interfaces/authenticated-request.interface';
import { AuditService } from '../services/audit.service';

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditLogInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly auditService: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const metadata = this.reflector.getAllAndOverride<AuditActionMetadata | undefined>(
      AUDIT_ACTION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!metadata) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      return next.handle();
    }

    const ipAddress =
      (typeof request.headers['x-forwarded-for'] === 'string'
        ? request.headers['x-forwarded-for'].split(',')[0]?.trim()
        : undefined) ??
      request.ip ??
      null;
    const userAgent =
      typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null;

    const paramKey = metadata.targetIdParam;
    const targetIdFromParams =
      paramKey && typeof request.params?.[paramKey] === 'string'
        ? request.params[paramKey]
        : undefined;

    return next.handle().pipe(
      tap((responseBody: unknown) => {
        const responseId =
          responseBody !== null &&
          typeof responseBody === 'object' &&
          'id' in (responseBody as Record<string, unknown>) &&
          typeof (responseBody as Record<string, unknown>).id === 'string'
            ? ((responseBody as Record<string, unknown>).id as string)
            : undefined;

        void this.auditService
          .record({
            actorId: user.sub,
            actorRole: user.role,
            action: metadata.action,
            targetEntity: metadata.targetEntity,
            targetId: targetIdFromParams ?? responseId ?? null,
            beforeJson: undefined,
            afterJson:
              request.body && typeof request.body === 'object' ? request.body : responseBody,
            ipAddress,
            userAgent,
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Unknown audit write error';
            this.logger.error(`Failed to persist audit log for ${metadata.action}: ${msg}`);
          });
      }),
    );
  }
}
