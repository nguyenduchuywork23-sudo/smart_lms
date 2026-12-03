import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureNestApplication } from './bootstrap';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
  });

  configureNestApplication(app);
  app.enableShutdownHooks();

  const port = Number.parseInt(process.env.API_PORT ?? process.env.PORT ?? '4000', 10);
  await app.listen(port, '0.0.0.0');
  logger.log(`Smart LMS API listening on http://0.0.0.0:${port}/api/v1 (Swagger: /api/docs)`);
}

void bootstrap();
