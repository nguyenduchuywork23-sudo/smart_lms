import { RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { HealthService } from './health.service';

describe('HealthService', () => {
  it('reports status="ok" when PostgreSQL, Redis, MinIO, and Gitea are healthy', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as PrismaService;
    const redis = {
      ping: jest.fn().mockResolvedValue('PONG'),
    } as unknown as RedisService;

    const service = new HealthService(prisma, redis);
    jest.spyOn(service, 'checkMinio').mockResolvedValue({ status: 'up', bucketCount: 4 });
    jest.spyOn(service, 'checkGitea').mockResolvedValue({ status: 'up', version: '1.22' });

    const report = await service.checkReadiness();
    expect(report.status).toBe('ok');
    expect(report.details.database.status).toBe('up');
    expect(report.details.redis.status).toBe('up');
    expect(report.details.minio.status).toBe('up');
    expect(report.details.gitea.status).toBe('up');
  });

  it('reports status="degraded" when Redis or Gitea is unreachable', async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as PrismaService;
    const redis = {
      ping: jest.fn().mockRejectedValue(new Error('Connection refused')),
    } as unknown as RedisService;

    const service = new HealthService(prisma, redis);
    jest.spyOn(service, 'checkMinio').mockResolvedValue({ status: 'up', bucketCount: 4 });
    jest.spyOn(service, 'checkGitea').mockResolvedValue({
      status: 'down',
      message: 'Gitea timeout',
    });

    const report = await service.checkReadiness();
    expect(report.status).toBe('degraded');
    expect(report.error.redis?.status).toBe('down');
    expect(report.error.gitea?.status).toBe('down');
    expect(report.info.database?.status).toBe('up');
  });

  it('exposes public maintenance state and enabled OAuth2 providers without leaking secrets', async () => {
    const prisma = {
      systemSetting: {
        findMany: jest.fn().mockResolvedValue([
          {
            key: 'maintenance.mode',
            valueJson: {
              enabled: true,
              reason: 'Security upgrade',
              estimatedEndAt: '2026-12-02T12:00:00.000Z',
            },
          },
          {
            key: 'oauth.providers',
            valueJson: {
              google: { enabled: true, clientId: 'cid', clientSecret: 'TOP_SECRET' },
              gitea: { enabled: true },
              oidc: { enabled: false },
            },
          },
        ]),
      },
    } as unknown as PrismaService;

    const redis = {
      get: jest.fn().mockResolvedValue('1'),
    } as unknown as RedisService;

    const service = new HealthService(prisma, redis);
    const status = await service.getPublicStatus();

    expect(status.status).toBe('maintenance');
    expect(status.maintenance.enabled).toBe(true);
    expect(status.oauthProviders).toEqual({
      google: true,
      gitea: true,
      oidc: false,
    });
    expect(status.enabledProviders).toEqual(['google', 'gitea']);
    expect(JSON.stringify(status)).not.toContain('TOP_SECRET');
  });
});
