import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { pino } from 'pino';
import { AppModule } from './app.module';
import { CONFIG, type Config } from './config/config';
import { configureApp } from './configure-app';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // rawBody: the webhook signature is computed over the exact bytes, not over parsed JSON.
    rawBody: true,
    // Hold Nest's start-up messages until configureApp() has installed the JSON logger.
    bufferLogs: true,
    // No console logger before that: after a failed start it would print the held messages as
    // plain text. The error itself is written as JSON below.
    logger: false,
    // Throw on a failed start instead of exiting inside Nest, where buffered logs would be lost.
    abortOnError: false,
  });
  configureApp(app);
  await app.listen(app.get<Config>(CONFIG).port);
}

bootstrap().catch((error: unknown) => {
  pino(pino.destination({ dest: 1, sync: true })).fatal({ err: error }, 'failed to start');
  process.exit(1);
});
