import { ListBucketsCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable } from '@nestjs/common';
import { RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import {
  DependencyIndicatorDto,
  HealthCheckResponseDto,
  PublicSystemStatusResponseDto,
} from './dto/health.dto';

@Injectable()
export class HealthService {
  private readonly s3Client: S3Client;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
  ) {
    const endpoint =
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
      endpoint,
      region,
      forcePathStyle: true,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }

  async checkReadiness(): Promise<HealthCheckResponseDto> {
    const [database, redis, minio, gitea] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
      this.checkMinio(),
      this.checkGitea(),
    ]);

    const details = { database, redis, minio, gitea };
    const info: Record<string, DependencyIndicatorDto> = {};
    const error: Record<string, DependencyIndicatorDto> = {};

    for (const [name, indicator] of Object.entries(details)) {
      if (indicator.status === 'up') {
        info[name] = indicator;
      } else {
        error[name] = indicator;
      }
    }

    const downCount = Object.keys(error).length;
    const status: 'ok' | 'degraded' | 'error' =
      downCount === 0 ? 'ok' : downCount === 4 ? 'error' : 'degraded';

    return {
      status,
      info,
      error,
      details,
    };
  }

  async checkDatabase(): Promise<DependencyIndicatorDto> {
    const start = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'up',
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'Database unreachable',
      };
    }
  }

  async checkRedis(): Promise<DependencyIndicatorDto> {
    const start = Date.now();
    try {
      const pong = await this.redisService.ping();
      if (pong === 'PONG') {
        return {
          status: 'up',
          latencyMs: Date.now() - start,
        };
      }
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: `Unexpected Redis response: ${pong}`,
      };
    } catch (err: unknown) {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'Redis unreachable',
      };
    }
  }

  async checkMinio(): Promise<DependencyIndicatorDto> {
    const start = Date.now();
    try {
      const output = await this.s3Client.send(new ListBucketsCommand({}));
      return {
        status: 'up',
        latencyMs: Date.now() - start,
        bucketCount: output.Buckets?.length ?? 0,
      };
    } catch (err: unknown) {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'MinIO unreachable',
      };
    }
  }

  async checkGitea(): Promise<DependencyIndicatorDto> {
    const start = Date.now();
    const giteaBaseUrl =
      process.env.GITEA_INTERNAL_URL ?? process.env.GITEA_URL ?? 'http://localhost:3002';
    try {
      const res = await fetch(`${giteaBaseUrl.replace(/\/$/, '')}/api/healthz`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const body = (await res
          .json()
          .catch(() => ({}))) as { status?: string; description?: string };
        return {
          status: 'up',
          latencyMs: Date.now() - start,
          version: body.description ?? 'healthy',
        };
      }
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: `HTTP ${res.status}`,
      };
    } catch (err: unknown) {
      return {
        status: 'down',
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'Gitea unreachable',
      };
    }
  }

  async getPublicStatus(): Promise<PublicSystemStatusResponseDto> {
    const [redisMaintenance, settings] = await Promise.all([
      this.redisService.get('sys:maintenance').catch(() => null),
      this.prisma.systemSetting
        .findMany({
          where: {
            key: { in: ['maintenance.mode', 'oauth.providers'] },
          },
          select: {
            key: true,
            valueJson: true,
          },
        })
        .catch(() => []),
    ]);

    const maintenanceSetting = settings.find((s) => s.key === 'maintenance.mode');
    const oauthSetting = settings.find((s) => s.key === 'oauth.providers');

    const maintObj =
      maintenanceSetting?.valueJson !== null &&
      typeof maintenanceSetting?.valueJson === 'object' &&
      !Array.isArray(maintenanceSetting.valueJson)
        ? (maintenanceSetting.valueJson as Record<string, unknown>)
        : {};

    const enabled =
      redisMaintenance !== null
        ? redisMaintenance === '1'
        : Boolean(maintObj.enabled === true);

    const reason = typeof maintObj.reason === 'string' ? maintObj.reason : null;
    const estimatedEndAt =
      typeof maintObj.estimatedEndAt === 'string' ? maintObj.estimatedEndAt : null;

    const oauthObj =
      oauthSetting?.valueJson !== null &&
      typeof oauthSetting?.valueJson === 'object' &&
      !Array.isArray(oauthSetting.valueJson)
        ? (oauthSetting.valueJson as Record<string, unknown>)
        : {};

    const readProviderEnabled = (slug: 'google' | 'gitea' | 'oidc'): boolean => {
      const entry = oauthObj[slug];
      if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
        return Boolean((entry as Record<string, unknown>).enabled !== false);
      }
      return true;
    };

    const oauthProviders = {
      google: readProviderEnabled('google'),
      gitea: readProviderEnabled('gitea'),
      oidc: readProviderEnabled('oidc'),
    };

    const enabledProviders: Array<'google' | 'gitea' | 'oidc'> = [];
    if (oauthProviders.google) enabledProviders.push('google');
    if (oauthProviders.gitea) enabledProviders.push('gitea');
    if (oauthProviders.oidc) enabledProviders.push('oidc');

    return {
      status: enabled ? 'maintenance' : 'operational',
      maintenance: {
        enabled,
        reason,
        estimatedEndAt,
      },
      oauthProviders,
      enabledProviders,
      version: '1.0.0',
      timestamp: new Date().toISOString(),
    };
  }
}
