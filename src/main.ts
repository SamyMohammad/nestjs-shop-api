import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { CONFIG, type Config } from './config/config';
import { configureApp } from './configure-app';

async function bootstrap(): Promise<void> {
  // rawBody: the webhook signature is computed over the exact bytes, not over parsed JSON.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  configureApp(app);
  await app.listen(app.get<Config>(CONFIG).port);
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
