import { z } from 'zod';
import { GlobalRole, SettingCategory } from '../enums';

export const JsonPrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | { [key: string]: JsonValue }
  | JsonValue[];

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([JsonPrimitiveSchema, z.array(JsonValueSchema), z.record(JsonValueSchema)]),
);

export const UpdateSystemSettingSchema = z.object({
  valueJson: z.record(JsonValueSchema),
  description: z.string().max(500).optional(),
  isSecret: z.boolean().optional(),
  category: z
    .enum([
      SettingCategory.STORAGE,
      SettingCategory.GITEA,
      SettingCategory.OAUTH,
      SettingCategory.SMTP,
      SettingCategory.SECURITY,
      SettingCategory.MAINTENANCE,
      SettingCategory.ACADEMIC_DEFAULT,
    ])
    .optional(),
});
export type UpdateSystemSettingInput = z.infer<typeof UpdateSystemSettingSchema>;

export const ToggleMaintenanceModeSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().max(500).nullable().optional(),
  estimatedEndAt: z.string().datetime().nullable().optional(),
});
export type ToggleMaintenanceModeInput = z.infer<typeof ToggleMaintenanceModeSchema>;

export const AuditLogFilterSchema = z.object({
  actorId: z.string().uuid().optional(),
  actorRole: z
    .enum([GlobalRole.SYSADMIN, GlobalRole.ADMIN, GlobalRole.TEACHER, GlobalRole.STUDENT])
    .optional(),
  action: z.string().trim().max(120).optional(),
  targetEntity: z.string().trim().max(80).optional(),
  targetId: z.string().trim().max(120).optional(),
  ipAddress: z.string().trim().max(64).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});
export type AuditLogFilterInput = z.infer<typeof AuditLogFilterSchema>;

export const AuditLogExportFilterSchema = AuditLogFilterSchema.omit({
  page: true,
  limit: true,
}).extend({
  format: z.enum(['csv', 'json']).default('json'),
});
export type AuditLogExportFilterInput = z.infer<typeof AuditLogExportFilterSchema>;

export const CanonicalBullQueueNames = [
  'gitea-autograde',
  'submission-integrity',
  'curriculum-unlock',
  'telemetry-rollup',
  'academic-workflows',
] as const;
export type CanonicalBullQueueName = (typeof CanonicalBullQueueNames)[number];

export interface SystemSettingSummary {
  key: string;
  category: SettingCategory;
  valueJson: JsonValue;
  isSecret: boolean;
  description: string | null;
  updatedById: string | null;
  updatedAt: string;
}

export interface MinioBucketHealthSummary {
  name: string;
  exists: boolean;
  objectCount: number;
  totalBytes: number;
}

export interface InfrastructureOverviewSummary {
  status: 'healthy' | 'degraded';
  checkedAt: string;
  postgres: {
    healthy: boolean;
    latencyMs: number;
    version: string;
  };
  redis: {
    healthy: boolean;
    latencyMs: number;
    usedMemoryHuman: string;
    usedMemoryBytes: number;
    connectedClients: number;
  };
  minio: {
    healthy: boolean;
    endpoint: string;
    buckets: MinioBucketHealthSummary[];
  };
  gitea: {
    healthy: boolean;
    url: string;
    version: string | null;
  };
  maintenance: {
    enabled: boolean;
    reason: string | null;
    estimatedEndAt: string | null;
  };
}

export interface FailedQueueJobExcerpt {
  id: string;
  name: string;
  failedReason: string;
  stacktraceExcerpt: string | null;
  attemptsMade: number;
  timestamp: number;
}

export interface BullQueueTelemetrySummary {
  queueName: CanonicalBullQueueName;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: boolean;
  failedJobs: FailedQueueJobExcerpt[];
}

export interface AuditLogRecordSummary {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: GlobalRole;
  action: string;
  targetEntity: string;
  targetId: string | null;
  beforeJson: JsonValue;
  afterJson: JsonValue;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}
