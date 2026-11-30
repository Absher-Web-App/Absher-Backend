import { ConfigService, type ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { configureApp } from '@absher/common';
import { paymentsConfig } from './config/payments.config.js';
import { PaymentsModule } from './payments.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(PaymentsModule);
  const config = app.get(ConfigService);

  const corsOrigins = config
    .getOrThrow<string>('CORS_ORIGINS')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  configureApp(app, {
    excludePrefix: ['internal/payments/hold'],
    corsOrigins,
  });

  const paymentsCfg = app.get<ConfigType<typeof paymentsConfig>>(
    paymentsConfig.KEY,
  );
  await app.listen(paymentsCfg.port);
}

await bootstrap();
