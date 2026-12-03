import { IncomingMessage, ServerResponse } from 'http';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { AUTH_ACCESS_COOKIE_NAME, AUTH_REFRESH_COOKIE_NAME } from '@smart-lms/shared';

export function buildSwaggerConfig(): Omit<OpenAPIObject, 'paths'> {
  return new DocumentBuilder()
    .setTitle('Smart LMS Zero-Contact Asynchronous API')
    .setDescription(
      'Enterprise 4-Tier RBAC REST API specification for Smart LMS (SysAdmin, Admin, Teacher, Student).',
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Short-lived 15m JWT Access Token',
      },
      'access-token',
    )
    .addCookieAuth(AUTH_ACCESS_COOKIE_NAME, {
      type: 'apiKey',
      in: 'cookie',
      name: AUTH_ACCESS_COOKIE_NAME,
      description: 'HttpOnly JWT Access Cookie for Next.js RSC & Middleware',
    })
    .addCookieAuth(AUTH_REFRESH_COOKIE_NAME, {
      type: 'apiKey',
      in: 'cookie',
      name: AUTH_REFRESH_COOKIE_NAME,
      description: 'HttpOnly 7-day Rotating Refresh Token Cookie',
    })
    .build();
}

export function configureNestApplication(app: INestApplication): OpenAPIObject {
  app.use(
    express.json({
      limit: '10mb',
      verify: (
        req: IncomingMessage & { rawBody?: Buffer },
        _res: ServerResponse,
        buf: Buffer,
      ) => {
        if (!req.rawBody) {
          req.rawBody = Buffer.from(buf);
        }
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cookieParser());

  const corsOrigins = (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'X-Gitea-Signature',
      'X-Gitea-Event',
    ],
  });

  app.setGlobalPrefix('api/v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = buildSwaggerConfig();
  const document = SwaggerModule.createDocument(app, swaggerConfig);

  SwaggerModule.setup('api/docs', app, document, {
    useGlobalPrefix: false,
    jsonDocumentUrl: 'api/docs-json',
  });

  return document;
}
