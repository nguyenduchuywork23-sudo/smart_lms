import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import {
  ALL_QUEUE_NAMES,
  buildBullRedisConnectionOptions,
  LMS_BULLMQ_CONFIG_KEY,
  QUEUE_DEFAULT_JOB_OPTIONS,
  resolveBullPrefix,
} from './queues.constants';
import { QueuesProducerService } from './queues-producer.service';

const registeredQueuesDynamicModule = BullModule.registerQueue(
  ...ALL_QUEUE_NAMES.map((name) => ({
    name,
    configKey: LMS_BULLMQ_CONFIG_KEY,
    defaultJobOptions: QUEUE_DEFAULT_JOB_OPTIONS[name],
  })),
);

/**
 * Global BullMQ Queue registration module (`db: 1`).
 * Safe to import in both HTTP API (`LmsDomainModule` -> `AppModule`) and Worker (`WorkerModule`)
 * without starting background consumer threads in the HTTP API server.
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync(LMS_BULLMQ_CONFIG_KEY, {
      useFactory: () => ({
        connection: buildBullRedisConnectionOptions(),
        prefix: resolveBullPrefix(),
      }),
    }),
    registeredQueuesDynamicModule,
  ],
  providers: [QueuesProducerService],
  exports: [registeredQueuesDynamicModule, QueuesProducerService],
})
export class QueuesModule {}
