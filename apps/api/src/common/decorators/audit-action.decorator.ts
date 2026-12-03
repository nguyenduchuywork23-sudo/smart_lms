import { SetMetadata } from '@nestjs/common';

export const AUDIT_ACTION_KEY = 'auditAction';

export interface AuditActionMetadata {
  action: string;
  targetEntity: string;
  targetIdParam?: string;
}

export const AuditAction = (metadata: AuditActionMetadata): MethodDecorator =>
  SetMetadata(AUDIT_ACTION_KEY, metadata);
