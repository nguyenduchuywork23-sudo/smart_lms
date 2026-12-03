import { Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import Redis from 'ioredis';
import { LmsQueueName } from '@smart-lms/shared';
import { GiteaModule } from './modules/gitea/gitea.module';
import { StorageCoreModule } from './modules/storage/storage-core.module';
import { PrismaModule, PrismaService } from './prisma';
import {
  ALL_QUEUE_NAMES,
  buildBullRedisConnectionOptions,
  QueuesWorkerModule,
} from './queues';

export interface WorkerHealthReport {
  readonly status: 'ok' | 'degraded';
  readonly service: 'smart-lms-worker';
  readonly queues: readonly LmsQueueName[];
  readonly checks: {
    readonly database: 'up' | 'down';
    readonly redis: 'up' | 'down';
  };
  readonly timestamp: string;
}

@Injectable()
export class WorkerHealthService implements OnModuleDestroy {
  private createProbeClient(): Redis {
    const conn = buildBullRedisConnectionOptions();
    const client = new Redis({
      host: conn.host,
      port: conn.port,
      password: conn.password,
      db: conn.db,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on('error', () => {
      // Handled per checkHealth() call without crashing process
    });
    return client;
  }

  private redisProbeClient: Redis;

  constructor(private readonly prisma: PrismaService) {
    this.redisProbeClient = this.createProbeClient();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redisProbeClient.status === 'ready') {
      await this.redisProbeClient.quit().catch(() => {
        this.redisProbeClient.disconnect();
      });
    } else {
      this.redisProbeClient.disconnect();
    }
  }

  async checkHealth(): Promise<WorkerHealthReport> {
    let databaseUp = false;
    let redisUp = false;

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      databaseUp = true;
    } catch {
      databaseUp = false;
    }

    try {
      if (
        this.redisProbeClient.status === 'end' ||
        this.redisProbeClient.status === 'close'
      ) {
        this.redisProbeClient = this.createProbeClient();
      }
      if (this.redisProbeClient.status === 'wait') {
        await this.redisProbeClient.connect();
      }
      const pong = await this.redisProbeClient.ping();
      redisUp = pong === 'PONG';
    } catch {
      redisUp = false;
      this.redisProbeClient.disconnect();
    }

    const healthy = databaseUp && redisUp;
    return {
      status: healthy ? 'ok' : 'degraded',
      service: 'smart-lms-worker',
      queues: ALL_QUEUE_NAMES,
      checks: {
        database: databaseUp ? 'up' : 'down',
        redis: redisUp ? 'up' : 'down',
      },
      timestamp: new Date().toISOString(),
    };
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    PrismaModule,
    StorageCoreModule,
    GiteaModule,
    QueuesWorkerModule,
  ],
  providers: [WorkerHealthService],
  exports: [WorkerHealthService],
})
export class WorkerModule {}
