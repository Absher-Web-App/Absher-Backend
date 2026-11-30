import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { configureApp, parseTrustProxy } from '@absher/common';
import { NotificationsModule } from './notifications.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(NotificationsModule);
  const config = app.get(ConfigService);

  const corsOrigins = config
    .getOrThrow<string>('CORS_ORIGINS')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  configureApp(app, {
    corsOrigins,
    trustProxy: parseTrustProxy(config.get<string>('TRUST_PROXY')),
  });

  const port =
    config.get<number>('NOTIFICATIONS_PORT') ??
    config.get<number>('PORT') ??
    3003;
  await app.listen(port);
}

await bootstrap();
