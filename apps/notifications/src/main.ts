import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { configureApp } from '@absher/common';
import { NotificationsModule } from './notifications.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(NotificationsModule);
  const config = app.get(ConfigService);
  configureApp(app, {
    corsOrigins: config
      .getOrThrow<string>('CORS_ORIGINS')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  });
  await app.listen(config.getOrThrow<number>('NOTIFICATIONS_PORT'));
}

await bootstrap();
