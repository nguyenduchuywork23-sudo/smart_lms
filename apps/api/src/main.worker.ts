import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as http from 'http';
import { WorkerHealthService, WorkerModule } from './worker.module';

export async function bootstrapWorker(): Promise<{
  close: () => Promise<void>;
}> {
  const logger = new Logger('WorkerBootstrap');
  const appContext = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['error', 'warn', 'log'],
  });
  appContext.enableShutdownHooks();

  const healthService = appContext.get(WorkerHealthService);
  const port = Number.parseInt(process.env.WORKER_PORT ?? '4001', 10) || 4001;
  const host = process.env.WORKER_HOST ?? '0.0.0.0';

  const probeServer = http.createServer(
    (req: http.IncomingMessage, res: http.ServerResponse) => {
      const requestPath = (req.url ?? '').split('?')[0];
      if (req.method === 'GET' && requestPath === '/worker/health') {
        void healthService
          .checkHealth()
          .then((report) => {
            const statusCode = report.status === 'ok' ? 200 : 503;
            const payload = JSON.stringify(report);
            res.writeHead(statusCode, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': Buffer.byteLength(payload),
              'Cache-Control': 'no-store',
            });
            res.end(payload);
          })
          .catch((err: unknown) => {
            const fallback = JSON.stringify({
              status: 'degraded',
              service: 'smart-lms-worker',
              error: err instanceof Error ? err.message : 'Health probe failure',
              timestamp: new Date().toISOString(),
            });
            res.writeHead(503, {
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': Buffer.byteLength(fallback),
            });
            res.end(fallback);
          });
        return;
      }

      const notFound = JSON.stringify({
        statusCode: 404,
        message: 'Worker internal probe only exposes GET /worker/health',
      });
      res.writeHead(404, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(notFound),
      });
      res.end(notFound);
    },
  );

  await new Promise<void>((resolve, reject) => {
    probeServer.once('error', reject);
    probeServer.listen(port, host, () => {
      probeServer.removeListener('error', reject);
      resolve();
    });
  });

  logger.log(
    `Smart LMS BullMQ Worker active (5 queues registered). Health probe listening on http://${host}:${port}/worker/health`,
  );

  let closing = false;
  const close = async (): Promise<void> => {
    if (closing) {
      return;
    }
    closing = true;
    await new Promise<void>((resolve) => {
      probeServer.close(() => resolve());
    });
    await appContext.close();
  };

  const handleSignal = (sig: NodeJS.Signals): void => {
    logger.log(`Received ${sig}; shutting down BullMQ worker cleanly...`);
    void close().finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGTERM', handleSignal);
  process.once('SIGINT', handleSignal);

  return { close };
}

if (require.main === module) {
  void bootstrapWorker().catch((err: unknown) => {
    const logger = new Logger('WorkerBootstrap');
    logger.error(
      `Fatal worker startup error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
