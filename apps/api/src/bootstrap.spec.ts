import * as crypto from 'crypto';
import { Controller, HttpCode, Module, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureNestApplication } from './bootstrap';
import { AuthenticatedRequest } from './common';

@Controller('webhooks/gitea-probe')
class RawBodyProbeController {
  @Post()
  @HttpCode(200)
  probe(@Req() req: AuthenticatedRequest): {
    hasRawBody: boolean;
    isBuffer: boolean;
    rawSha256: string;
    parsedRef: string | null;
  } {
    const raw = req.rawBody;
    const rawSha256 = raw
      ? crypto.createHmac('sha256', 'webhook-secret').update(raw).digest('hex')
      : '';
    const bodyObj = (req.body ?? {}) as Record<string, unknown>;
    return {
      hasRawBody: Boolean(raw),
      isBuffer: Buffer.isBuffer(raw),
      rawSha256,
      parsedRef: typeof bodyObj.ref === 'string' ? bodyObj.ref : null,
    };
  }
}

@Module({
  controllers: [RawBodyProbeController],
})
class RawBodyProbeModule {}

describe('configureNestApplication rawBody webhook support', () => {
  const exactRawPayload = '{"ref":"refs/heads/main",  "after": "abcdef1234567890" }';
  const expectedHmac = crypto
    .createHmac('sha256', 'webhook-secret')
    .update(Buffer.from(exactRawPayload, 'utf8'))
    .digest('hex');

  it('populates req.rawBody Buffer in Supertest createNestApplication() without rawBody option', async () => {
    const modRef = await Test.createTestingModule({
      imports: [RawBodyProbeModule],
    }).compile();

    const app = modRef.createNestApplication();
    configureNestApplication(app);
    await app.init();

    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/webhooks/gitea-probe')
        .set('Content-Type', 'application/json')
        .send(exactRawPayload)
        .expect(200);

      expect(res.body).toEqual({
        hasRawBody: true,
        isBuffer: true,
        rawSha256: expectedHmac,
        parsedRef: 'refs/heads/main',
      });
    } finally {
      await app.close();
    }
  });

  it('populates req.rawBody Buffer when createNestApplication({ rawBody: true }) is also enabled', async () => {
    const modRef = await Test.createTestingModule({
      imports: [RawBodyProbeModule],
    }).compile();

    const app = modRef.createNestApplication({ rawBody: true });
    configureNestApplication(app);
    await app.init();

    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/webhooks/gitea-probe')
        .set('Content-Type', 'application/json')
        .send(exactRawPayload)
        .expect(200);

      expect(res.body).toEqual({
        hasRawBody: true,
        isBuffer: true,
        rawSha256: expectedHmac,
        parsedRef: 'refs/heads/main',
      });
    } finally {
      await app.close();
    }
  });
});
