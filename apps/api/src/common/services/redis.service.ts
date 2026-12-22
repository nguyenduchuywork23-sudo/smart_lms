import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis;

  constructor() {
    const host = process.env.REDIS_HOST ?? 'localhost';
    const port = Number(process.env.REDIS_PORT ?? 6379);
    const password = process.env.REDIS_PASSWORD || undefined;
    const db = Number(process.env.REDIS_CACHE_DB ?? 0);

    this.client = new Redis({
      host,
      port,
      password,
      db,
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });

    this.client.on('error', (err: Error) => {
      if (process.env.OPENAPI_EXPORT !== 'true' && process.env.NODE_ENV !== 'test') {
        this.logger.warn(`Redis client warning: ${err.message}`);
      }
    });
  }

  async onModuleInit(): Promise<void> {
    if (process.env.OPENAPI_EXPORT === 'true') {
      return;
    }
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status !== 'end' && this.client.status !== 'wait') {
      await this.client.quit();
    } else if (this.client.status === 'wait') {
      this.client.disconnect();
    }
  }

  getClient(): Redis {
    return this.client;
  }

  private async ensureConnected(): Promise<void> {
    if (this.client.status === 'wait') {
      await this.client.connect();
    }
  }

  async get(key: string): Promise<string | null> {
    await this.ensureConnected();
    return this.client.get(key);
  }

  /**
   * Atomic single-use read-and-delete (Redis 6.2+/7 native GETDEL) for OAuth2 state
   * consumption under concurrent callbacks.
   */
  async getdel(key: string): Promise<string | null> {
    await this.ensureConnected();
    return this.client.getdel(key);
  }

  async mget(...keys: string[]): Promise<Array<string | null>> {
    if (keys.length === 0) {
      return [];
    }
    await this.ensureConnected();
    return this.client.mget(...keys);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    await this.ensureConnected();
    if (ttlSeconds && ttlSeconds > 0) {
      await this.client.set(key, value, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, value);
    }
  }

  async setNx(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    await this.ensureConnected();
    const res = await this.client.set(key, value, 'EX', ttlSeconds, 'NX');
    return res === 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    if (keys.length === 0) {
      return 0;
    }
    await this.ensureConnected();
    return this.client.del(...keys);
  }

  async saddWithTtl(key: string, member: string, ttlSeconds: number): Promise<void> {
    await this.ensureConnected();
    await this.client.multi().sadd(key, member).expire(key, ttlSeconds).exec();
  }

  async smembers(key: string): Promise<string[]> {
    await this.ensureConnected();
    return this.client.smembers(key);
  }

  async ping(): Promise<string> {
    await this.ensureConnected();
    return this.client.ping();
  }

  async info(section?: string): Promise<string> {
    await this.ensureConnected();
    return section ? this.client.info(section) : this.client.info();
  }

  async invalidateEnrollmentContext(sectionId: string, userId: string): Promise<void> {
    await this.del(`ctx:enroll:${sectionId}:${userId}`);
  }

  async invalidateSectionEnrollments(sectionId: string, userIds: string[]): Promise<void> {
    const uniqueIds = Array.from(new Set(userIds));
    if (uniqueIds.length === 0) {
      return;
    }
    const keys = uniqueIds.map((uid) => `ctx:enroll:${sectionId}:${uid}`);
    await this.del(...keys);
  }
}
