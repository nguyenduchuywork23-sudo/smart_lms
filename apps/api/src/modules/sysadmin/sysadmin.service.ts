import * as crypto from 'crypto';
import {
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { GlobalRole as PrismaGlobalRole, Prisma } from '@prisma/client';
import { stringify } from 'csv-stringify/sync';
import { GlobalRole, JsonValue } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import {
  AuditLogExportQueryDto,
  AuditLogItemDto,
  AuditLogQueryDto,
  BackupTriggerResponseDto,
  InfrastructureOverviewResponseDto,
  MinioBucketStatDto,
  PaginatedAuditLogsResponseDto,
} from './dto/sysadmin.dto';
import { SysAdminSettingsService } from './sysadmin-settings.service';

const CANONICAL_BUCKETS = [
  process.env.MINIO_BUCKET_CURRICULUM ?? 'lms-curriculum',
  process.env.MINIO_BUCKET_SUBMISSIONS ?? 'lms-submissions',
  process.env.MINIO_BUCKET_TICKETS ?? 'lms-tickets',
  process.env.MINIO_BUCKET_PROCTORING ?? 'lms-proctoring',
];

@Injectable()
export class SysAdminService implements OnModuleDestroy {
  private readonly s3Client: S3Client;
  private readonly minioEndpoint: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly settingsService: SysAdminSettingsService,
  ) {
    this.minioEndpoint =
      process.env.MINIO_INTERNAL_ENDPOINT ??
      process.env.MINIO_ENDPOINT ??
      'http://localhost:9000';
    const region = process.env.MINIO_REGION ?? 'us-east-1';
    const accessKeyId =
      process.env.MINIO_ACCESS_KEY ?? process.env.MINIO_ROOT_USER ?? 'lms_minio_admin';
    const secretAccessKey =
      process.env.MINIO_SECRET_KEY ??
      process.env.MINIO_ROOT_PASSWORD ??
      'SmartLmsMinioSecret2026!';

    this.s3Client = new S3Client({
      endpoint: this.minioEndpoint,
      region,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });
  }

  onModuleDestroy(): void {
    this.s3Client.destroy();
  }

  async getInfrastructureOverview(): Promise<InfrastructureOverviewResponseDto> {
    const [postgres, redis, minio, gitea, maintenanceSetting, redisMaint] = await Promise.all([
      this.inspectPostgres(),
      this.inspectRedis(),
      this.inspectMinio(),
      this.inspectGitea(),
      this.prisma.systemSetting
        .findUnique({ where: { key: 'maintenance.mode' } })
        .catch(() => null),
      this.redisService.get('sys:maintenance').catch(() => null),
    ]);

    const maintJson =
      maintenanceSetting?.valueJson !== null &&
      typeof maintenanceSetting?.valueJson === 'object' &&
      !Array.isArray(maintenanceSetting?.valueJson)
        ? (maintenanceSetting.valueJson as Record<string, unknown>)
        : {};

    const enabled =
      redisMaint !== null ? redisMaint === '1' : Boolean(maintJson.enabled === true);

    const allHealthy =
      postgres.healthy && redis.healthy && minio.healthy && gitea.healthy;

    return {
      status: allHealthy ? 'healthy' : 'degraded',
      checkedAt: new Date().toISOString(),
      postgres,
      redis,
      minio,
      gitea,
      maintenance: {
        enabled,
        reason: typeof maintJson.reason === 'string' ? maintJson.reason : null,
        estimatedEndAt:
          typeof maintJson.estimatedEndAt === 'string' ? maintJson.estimatedEndAt : null,
      },
    };
  }

  async triggerMetadataBackup(
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<BackupTriggerResponseDto> {
    const backupId = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const [settings, terms, departments, courses, sections, userCounts] = await Promise.all([
      this.settingsService.listSettings(),
      this.prisma.academicTerm.findMany({ orderBy: { startDate: 'desc' } }),
      this.prisma.department.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.course.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.courseSection.findMany({ orderBy: { createdAt: 'desc' } }),
      this.prisma.user.groupBy({
        by: ['role'],
        _count: { _all: true },
      }),
    ]);

    const snapshotPayload = {
      backupId,
      createdAt,
      triggeredBy: actor.sub,
      settings,
      catalog: {
        terms,
        departments,
        courses,
        sections,
      },
      userCounts: userCounts.map((g) => ({
        role: g.role,
        count: g._count._all,
      })),
    };

    const jsonBuffer = Buffer.from(JSON.stringify(snapshotPayload, null, 2), 'utf8');
    const bucket = CANONICAL_BUCKETS[0] ?? 'lms-curriculum';
    const safeTimestamp = createdAt.replace(/[:.]/g, '-');
    const objectKey = `system-backups/metadata-snapshot-${safeTimestamp}-${backupId.slice(0, 8)}.json`;

    await this.s3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: jsonBuffer,
        ContentType: 'application/json',
      }),
    );

    await this.auditService.record({
      actorId: actor.sub,
      actorRole: GlobalRole.SYSADMIN,
      action: 'SYSADMIN_BACKUP_SNAPSHOT_TRIGGERED',
      targetEntity: 'SystemBackup',
      targetId: backupId,
      afterJson: {
        bucket,
        objectKey,
        sizeBytes: jsonBuffer.byteLength,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      triggered: true,
      backupId,
      bucket,
      objectKey,
      sizeBytes: jsonBuffer.byteLength,
      createdAt,
    };
  }

  async queryAuditLogs(query: AuditLogQueryDto): Promise<PaginatedAuditLogsResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const skip = (page - 1) * limit;
    const where = this.buildAuditWhereClause(query);

    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        include: {
          actor: {
            select: { email: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    const items: AuditLogItemDto[] = rows.map((row) => ({
      id: row.id,
      actorId: row.actorId,
      actorEmail: row.actor?.email ?? null,
      actorRole: row.actorRole as GlobalRole,
      action: row.action,
      targetEntity: row.targetEntity,
      targetId: row.targetId,
      beforeJson: (row.beforeJson ?? null) as JsonValue,
      afterJson: (row.afterJson ?? null) as JsonValue,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async exportAuditLogs(
    query: AuditLogExportQueryDto,
  ): Promise<{ format: 'csv' | 'json'; content: string; items: AuditLogItemDto[] }> {
    const where = this.buildAuditWhereClause(query);
    const rows = await this.prisma.auditLog.findMany({
      where,
      include: {
        actor: {
          select: { email: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });

    const items: AuditLogItemDto[] = rows.map((row) => ({
      id: row.id,
      actorId: row.actorId,
      actorEmail: row.actor?.email ?? null,
      actorRole: row.actorRole as GlobalRole,
      action: row.action,
      targetEntity: row.targetEntity,
      targetId: row.targetId,
      beforeJson: (row.beforeJson ?? null) as JsonValue,
      afterJson: (row.afterJson ?? null) as JsonValue,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
    }));

    const format = query.format === 'csv' ? 'csv' : 'json';
    if (format === 'csv') {
      const csvRows = items.map((item) => ({
        id: item.id,
        createdAt: item.createdAt,
        actorId: item.actorId ?? '',
        actorEmail: item.actorEmail ?? '',
        actorRole: item.actorRole,
        action: item.action,
        targetEntity: item.targetEntity,
        targetId: item.targetId ?? '',
        ipAddress: item.ipAddress ?? '',
        userAgent: item.userAgent ?? '',
        beforeJson: item.beforeJson !== null ? JSON.stringify(item.beforeJson) : '',
        afterJson: item.afterJson !== null ? JSON.stringify(item.afterJson) : '',
      }));

      const csvString = stringify(csvRows, {
        header: true,
        columns: [
          'id',
          'createdAt',
          'actorId',
          'actorEmail',
          'actorRole',
          'action',
          'targetEntity',
          'targetId',
          'ipAddress',
          'userAgent',
          'beforeJson',
          'afterJson',
        ],
      });
      return { format: 'csv', content: csvString, items };
    }

    return {
      format: 'json',
      content: JSON.stringify({
        exportedAt: new Date().toISOString(),
        count: items.length,
        items,
      }),
      items,
    };
  }

  private buildAuditWhereClause(query: AuditLogQueryDto): Prisma.AuditLogWhereInput {
    const where: Prisma.AuditLogWhereInput = {};

    if (query.actorId) {
      where.actorId = query.actorId;
    }
    if (query.actorRole) {
      where.actorRole = query.actorRole as PrismaGlobalRole;
    }
    if (query.action) {
      where.action = { contains: query.action, mode: 'insensitive' };
    }
    if (query.targetEntity) {
      where.targetEntity = { equals: query.targetEntity, mode: 'insensitive' };
    }
    if (query.targetId) {
      where.targetId = query.targetId;
    }
    if (query.ipAddress) {
      where.ipAddress = query.ipAddress;
    }
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }

    return where;
  }

  private async inspectPostgres(): Promise<{
    healthy: boolean;
    latencyMs: number;
    version: string;
  }> {
    const start = Date.now();
    try {
      const rows = await this.prisma.$queryRaw<Array<{ version: string }>>`SELECT version()`;
      const rawVersion = rows[0]?.version ?? 'PostgreSQL 16';
      return {
        healthy: true,
        latencyMs: Date.now() - start,
        version: rawVersion.split(',')[0] ?? rawVersion,
      };
    } catch {
      return {
        healthy: false,
        latencyMs: Date.now() - start,
        version: 'unavailable',
      };
    }
  }

  private async inspectRedis(): Promise<{
    healthy: boolean;
    latencyMs: number;
    usedMemoryHuman: string;
    usedMemoryBytes: number;
    connectedClients: number;
  }> {
    const start = Date.now();
    try {
      const [memInfo, clientsInfo] = await Promise.all([
        this.redisService.info('memory'),
        this.redisService.info('clients'),
      ]);

      const usedMemoryHuman =
        this.extractRedisInfoField(memInfo, 'used_memory_human') ?? '0B';
      const usedMemoryBytes = Number.parseInt(
        this.extractRedisInfoField(memInfo, 'used_memory') ?? '0',
        10,
      );
      const connectedClients = Number.parseInt(
        this.extractRedisInfoField(clientsInfo, 'connected_clients') ?? '1',
        10,
      );

      return {
        healthy: true,
        latencyMs: Date.now() - start,
        usedMemoryHuman,
        usedMemoryBytes: Number.isNaN(usedMemoryBytes) ? 0 : usedMemoryBytes,
        connectedClients: Number.isNaN(connectedClients) ? 1 : connectedClients,
      };
    } catch {
      return {
        healthy: false,
        latencyMs: Date.now() - start,
        usedMemoryHuman: '0B',
        usedMemoryBytes: 0,
        connectedClients: 0,
      };
    }
  }

  private extractRedisInfoField(infoText: string, key: string): string | null {
    const lines = infoText.split(/\r?\n/);
    for (const line of lines) {
      if (line.startsWith(`${key}:`)) {
        return line.slice(key.length + 1).trim();
      }
    }
    return null;
  }

  private async inspectMinio(): Promise<{
    healthy: boolean;
    endpoint: string;
    buckets: MinioBucketStatDto[];
  }> {
    try {
      const bucketList = await this.s3Client.send(new ListBucketsCommand({}));
      const existingNames = new Set(
        (bucketList.Buckets ?? []).map((b) => b.Name ?? '').filter(Boolean),
      );

      const buckets: MinioBucketStatDto[] = await Promise.all(
        CANONICAL_BUCKETS.map(async (bucketName) => {
          if (!existingNames.has(bucketName)) {
            return {
              name: bucketName,
              exists: false,
              objectCount: 0,
              totalBytes: 0,
            };
          }
          try {
            const objects = await this.s3Client.send(
              new ListObjectsV2Command({ Bucket: bucketName, MaxKeys: 1000 }),
            );
            const contents = objects.Contents ?? [];
            const totalBytes = contents.reduce((sum, obj) => sum + (obj.Size ?? 0), 0);
            return {
              name: bucketName,
              exists: true,
              objectCount: objects.KeyCount ?? contents.length,
              totalBytes,
            };
          } catch {
            return {
              name: bucketName,
              exists: true,
              objectCount: 0,
              totalBytes: 0,
            };
          }
        }),
      );

      return {
        healthy: buckets.every((b) => b.exists),
        endpoint: this.minioEndpoint,
        buckets,
      };
    } catch {
      return {
        healthy: false,
        endpoint: this.minioEndpoint,
        buckets: CANONICAL_BUCKETS.map((name) => ({
          name,
          exists: false,
          objectCount: 0,
          totalBytes: 0,
        })),
      };
    }
  }

  private async inspectGitea(): Promise<{
    healthy: boolean;
    url: string;
    version: string | null;
  }> {
    const baseUrl = (
      process.env.GITEA_INTERNAL_URL ??
      process.env.GITEA_URL ??
      'http://localhost:3002'
    ).replace(/\/$/, '');

    try {
      const healthRes = await fetch(`${baseUrl}/api/healthz`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      let version: string | null = null;
      const rawToken = process.env.GITEA_ADMIN_TOKEN?.trim();
      const isPlaceholder =
        !rawToken || /^(replace[-_]|pending[-_]bootstrap|changeme|placeholder|<)/i.test(rawToken);
      const adminUser = process.env.GITEA_ADMIN_USERNAME?.trim() || 'lms-gitea-admin';
      const adminPass = process.env.GITEA_ADMIN_PASSWORD?.trim() || 'SmartLmsGiteaAdmin2026!';
      const authHeader = !isPlaceholder
        ? `token ${rawToken}`
        : `Basic ${Buffer.from(`${adminUser}:${adminPass}`, 'utf8').toString('base64')}`;

      const verRes = await fetch(`${baseUrl}/api/v1/version`, {
        method: 'GET',
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(3000),
      }).catch(() => null);
      if (verRes && verRes.ok) {
        const verJson = (await verRes.json().catch(() => ({}))) as { version?: string };
        version = verJson.version ?? null;
      }
      return {
        healthy: healthRes.ok,
        url: baseUrl,
        version,
      };
    } catch {
      return {
        healthy: false,
        url: baseUrl,
        version: null,
      };
    }
  }
}
