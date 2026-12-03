import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { buildSwaggerConfig } from './bootstrap';

async function exportOpenApiSpec(): Promise<void> {
  process.env.OPENAPI_EXPORT = 'true';

  const app = await NestFactory.create(AppModule, {
    logger: ['error'],
    rawBody: true,
  });

  app.setGlobalPrefix('api/v1');

  const config = buildSwaggerConfig();
  const document = SwaggerModule.createDocument(app, config);

  const outputPath = path.resolve(
    __dirname,
    '../../../packages/shared/openapi/openapi.json',
  );
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(document, null, 2), 'utf8');

  const pathCount = Object.keys(document.paths ?? {}).length;
  const schemaCount = Object.keys(document.components?.schemas ?? {}).length;

  console.log(
    `[openapi-export] Exported OpenAPI ${document.openapi} spec to ${outputPath} (${pathCount} paths, ${schemaCount} schemas)`,
  );

  await app.close();
}

exportOpenApiSpec()
  .then(() => {
    process.exit(0);
  })
  .catch((err: unknown) => {
    console.error('[openapi-export] Failed to export OpenAPI spec:', err);
    process.exit(1);
  });
