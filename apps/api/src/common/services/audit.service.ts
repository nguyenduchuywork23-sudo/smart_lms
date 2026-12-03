import { Injectable } from '@nestjs/common';
import { GlobalRole as PrismaGlobalRole, Prisma } from '@prisma/client';
import { GlobalRole } from '@smart-lms/shared';
import { PrismaService } from '../../prisma';

const SENSITIVE_FIELD_REGEX =
  /password|secret|token|hash|recovery|authtag|^iv$|privatekey|authorization|cookie|totp|otpauth/i;

export interface RecordAuditLogInput {
  actorId?: string | null;
  actorRole: GlobalRole;
  action: string;
  targetEntity: string;
  targetId?: string | null;
  beforeJson?: unknown;
  afterJson?: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function scrubSensitiveValue(input: unknown, depth = 0): Prisma.InputJsonValue | undefined {
  if (input === undefined) {
    return undefined;
  }
  if (input === null) {
    return null as unknown as Prisma.InputJsonValue;
  }
  if (depth > 8) {
    return '[TRUNCATED]';
  }
  if (input instanceof Date) {
    return input.toISOString();
  }
  if (typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => {
      const scrubbed = scrubSensitiveValue(item, depth + 1);
      return scrubbed === undefined ? null : scrubbed;
    }) as Prisma.InputJsonArray;
  }
  if (typeof input === 'object') {
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (value === undefined) {
        continue;
      }
      if (SENSITIVE_FIELD_REGEX.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        const nested = scrubSensitiveValue(value, depth + 1);
        out[key] = nested === undefined ? null : nested;
      }
    }
    return out as Prisma.InputJsonObject;
  }
  return String(input);
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    entry: RecordAuditLogInput,
    tx?: Prisma.TransactionClient,
  ): Promise<{ id: string; createdAt: Date }> {
    const client = tx ?? this.prisma;
    const beforeScrubbed =
      entry.beforeJson === undefined
        ? undefined
        : entry.beforeJson === null
          ? Prisma.JsonNull
          : scrubSensitiveValue(entry.beforeJson);
    const afterScrubbed =
      entry.afterJson === undefined
        ? undefined
        : entry.afterJson === null
          ? Prisma.JsonNull
          : scrubSensitiveValue(entry.afterJson);

    return client.auditLog.create({
      data: {
        actorId: entry.actorId ?? null,
        actorRole: entry.actorRole as PrismaGlobalRole,
        action: entry.action.slice(0, 120),
        targetEntity: entry.targetEntity.slice(0, 80),
        targetId: entry.targetId ? String(entry.targetId).slice(0, 120) : null,
        beforeJson: beforeScrubbed,
        afterJson: afterScrubbed,
        ipAddress: entry.ipAddress ? entry.ipAddress.slice(0, 64) : null,
        userAgent: entry.userAgent ? entry.userAgent.slice(0, 512) : null,
      },
      select: {
        id: true,
        createdAt: true,
      },
    });
  }
}
