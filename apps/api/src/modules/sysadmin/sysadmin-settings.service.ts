import { BadRequestException, Injectable } from '@nestjs/common';
import {
  Prisma,
  SettingCategory as PrismaSettingCategory,
  SystemSetting,
} from '@prisma/client';
import { z } from 'zod';
import {
  GlobalRole,
  JsonValue,
  JsonValueSchema,
  SettingCategory,
} from '@smart-lms/shared';
import {
  AuditService,
  AuthenticatedUser,
  decryptAes256Gcm,
  encryptAes256Gcm,
  maskSecretJson,
  RedisService,
} from '../../common';
import { PrismaService } from '../../prisma';
import {
  MaintenanceModeResponseDto,
  SystemSettingItemDto,
  ToggleMaintenanceModeRequestDto,
  UpdateSystemSettingRequestDto,
} from './dto/sysadmin.dto';

interface EncryptedSecretEnvelope {
  __aes256gcm: true;
  ciphertext: string;
  iv: string;
  authTag: string;
}

function isEncryptedEnvelope(val: unknown): val is EncryptedSecretEnvelope {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const obj = val as Record<string, unknown>;
  return (
    obj.__aes256gcm === true &&
    typeof obj.ciphertext === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.authTag === 'string'
  );
}

const CATEGORY_VALIDATORS: Record<SettingCategory, z.ZodType<Record<string, JsonValue>>> = {
  [SettingCategory.STORAGE]: z
    .object({
      maxMb: z.number().positive().max(10240).optional(),
      mimeTypes: z.array(z.string().min(3)).optional(),
    })
    .passthrough() as unknown as z.ZodType<Record<string, JsonValue>>,
  [SettingCategory.GITEA]: z.record(JsonValueSchema),
  [SettingCategory.OAUTH]: z.record(JsonValueSchema),
  [SettingCategory.SMTP]: z.record(JsonValueSchema),
  [SettingCategory.SECURITY]: z.record(JsonValueSchema),
  [SettingCategory.MAINTENANCE]: z
    .object({
      enabled: z.boolean(),
      reason: z.string().nullable().optional(),
      estimatedEndAt: z.string().nullable().optional(),
    })
    .passthrough() as unknown as z.ZodType<Record<string, JsonValue>>,
  [SettingCategory.ACADEMIC_DEFAULT]: z.record(JsonValueSchema),
};

@Injectable()
export class SysAdminSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
  ) {}

  private getSettingsEncryptionKey(): string {
    return (
      process.env.SETTINGS_ENCRYPTION_KEY ??
      process.env.TOTP_ENCRYPTION_KEY ??
      'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'
    );
  }

  encryptSecretPayload(valueJson: JsonValue): EncryptedSecretEnvelope {
    const serialized = JSON.stringify(valueJson);
    const enc = encryptAes256Gcm(serialized, this.getSettingsEncryptionKey());
    return {
      __aes256gcm: true,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
    };
  }

  decryptSecretPayload(storedJson: unknown): JsonValue {
    if (isEncryptedEnvelope(storedJson)) {
      const plaintext = decryptAes256Gcm(
        {
          ciphertext: storedJson.ciphertext,
          iv: storedJson.iv,
          authTag: storedJson.authTag,
        },
        this.getSettingsEncryptionKey(),
      );
      return JSON.parse(plaintext) as JsonValue;
    }
    return (storedJson ?? null) as JsonValue;
  }

  serializeSetting(row: SystemSetting): SystemSettingItemDto {
    const decoded = row.isSecret
      ? this.decryptSecretPayload(row.valueJson)
      : (row.valueJson as JsonValue);
    const safeValue = row.isSecret ? maskSecretJson(decoded) : decoded;

    return {
      key: row.key,
      category: row.category as SettingCategory,
      valueJson: safeValue,
      isSecret: row.isSecret,
      description: row.description,
      updatedById: row.updatedById,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  validateValueForCategory(category: SettingCategory, valueJson: Record<string, JsonValue>): void {
    const schema = CATEGORY_VALIDATORS[category];
    const parsed = schema.safeParse(valueJson);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: 'INVALID_SYSTEM_SETTING_PAYLOAD',
        message: `Invalid configuration payload for category ${category}`,
        details: parsed.error.issues,
      });
    }
  }

  async listSettings(category?: SettingCategory): Promise<SystemSettingItemDto[]> {
    const rows = await this.prisma.systemSetting.findMany({
      where: category ? { category: category as PrismaSettingCategory } : undefined,
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
    return rows.map((row) => this.serializeSetting(row));
  }

  async updateSetting(
    key: string,
    dto: UpdateSystemSettingRequestDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<SystemSettingItemDto> {
    const trimmedKey = key.trim();
    if (!trimmedKey || trimmedKey.length > 100) {
      throw new BadRequestException({
        errorCode: 'INVALID_SETTING_KEY',
        message: 'Setting key must be between 1 and 100 characters',
      });
    }

    const existing = await this.prisma.systemSetting.findUnique({
      where: { key: trimmedKey },
    });

    const resolvedCategory: SettingCategory =
      dto.category ??
      (existing?.category as SettingCategory | undefined) ??
      this.inferCategoryFromKey(trimmedKey);

    this.validateValueForCategory(resolvedCategory, dto.valueJson);

    const resolvedIsSecret = dto.isSecret ?? existing?.isSecret ?? false;

    const beforeDecoded = existing
      ? existing.isSecret
        ? maskSecretJson(this.decryptSecretPayload(existing.valueJson))
        : (existing.valueJson as JsonValue)
      : null;

    const afterAuditSafe = resolvedIsSecret ? maskSecretJson(dto.valueJson) : dto.valueJson;

    // Preserve direct compatibility for gitea.adminToken while encrypting other secret payloads
    const persistedJson: Prisma.InputJsonValue =
      resolvedIsSecret && trimmedKey !== 'gitea.adminToken'
        ? (this.encryptSecretPayload(dto.valueJson) as unknown as Prisma.InputJsonObject)
        : (dto.valueJson as unknown as Prisma.InputJsonObject);

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.systemSetting.upsert({
        where: { key: trimmedKey },
        update: {
          category: resolvedCategory as PrismaSettingCategory,
          valueJson: persistedJson,
          isSecret: resolvedIsSecret,
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          updatedById: actor.sub,
        },
        create: {
          key: trimmedKey,
          category: resolvedCategory as PrismaSettingCategory,
          valueJson: persistedJson,
          isSecret: resolvedIsSecret,
          description: dto.description ?? null,
          updatedById: actor.sub,
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.SYSADMIN,
          action: 'SYSADMIN_SETTING_UPDATED',
          targetEntity: 'SystemSetting',
          targetId: trimmedKey,
          beforeJson: beforeDecoded,
          afterJson: afterAuditSafe,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return saved;
    });

    if (trimmedKey === 'maintenance.mode') {
      const enabled = Boolean(dto.valueJson.enabled === true);
      await this.redisService.set('sys:maintenance', enabled ? '1' : '0');
    }

    return this.serializeSetting(updated);
  }

  async toggleMaintenanceMode(
    dto: ToggleMaintenanceModeRequestDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<MaintenanceModeResponseDto> {
    const existing = await this.prisma.systemSetting.findUnique({
      where: { key: 'maintenance.mode' },
    });

    const nextValue = {
      enabled: dto.enabled,
      reason: dto.enabled ? (dto.reason ?? 'Scheduled emergency maintenance') : null,
      estimatedEndAt: dto.enabled ? (dto.estimatedEndAt ?? null) : null,
    };

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.systemSetting.upsert({
        where: { key: 'maintenance.mode' },
        update: {
          category: PrismaSettingCategory.MAINTENANCE,
          valueJson: nextValue,
          isSecret: false,
          updatedById: actor.sub,
        },
        create: {
          key: 'maintenance.mode',
          category: PrismaSettingCategory.MAINTENANCE,
          valueJson: nextValue,
          isSecret: false,
          description: 'Global emergency Maintenance Mode lockout state.',
          updatedById: actor.sub,
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.SYSADMIN,
          action: dto.enabled
            ? 'SYSADMIN_MAINTENANCE_ENABLED'
            : 'SYSADMIN_MAINTENANCE_DISABLED',
          targetEntity: 'SystemSetting',
          targetId: 'maintenance.mode',
          beforeJson: existing?.valueJson ?? null,
          afterJson: nextValue,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return saved;
    });

    await this.redisService.set('sys:maintenance', dto.enabled ? '1' : '0');

    return {
      enabled: nextValue.enabled,
      reason: nextValue.reason,
      estimatedEndAt: nextValue.estimatedEndAt,
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  private inferCategoryFromKey(key: string): SettingCategory {
    if (key.startsWith('storage.')) return SettingCategory.STORAGE;
    if (key.startsWith('gitea.')) return SettingCategory.GITEA;
    if (key.startsWith('oauth.')) return SettingCategory.OAUTH;
    if (key.startsWith('smtp.')) return SettingCategory.SMTP;
    if (key.startsWith('maintenance.')) return SettingCategory.MAINTENANCE;
    if (key.startsWith('academic.')) return SettingCategory.ACADEMIC_DEFAULT;
    return SettingCategory.SECURITY;
  }
}
