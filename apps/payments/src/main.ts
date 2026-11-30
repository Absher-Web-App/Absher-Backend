import { ConfigService, type ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { configureApp, parseTrustProxy } from '@absher/common';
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
    trustProxy: parseTrustProxy(config.get<string>('TRUST_PROXY')),
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Absher Payments API')
    .setDescription('Absher (أبشر) Escrow Payments & Settlements Service')
    .setVersion('1.0.0')
    .addBearerAuth()
    .addApiKey(
      { type: 'apiKey', in: 'header', name: 'x-internal-api-key' },
      'InternalApiKeyAuth',
    )
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs/payments', app, document);

  const paymentsCfg = app.get<ConfigType<typeof paymentsConfig>>(
    paymentsConfig.KEY,
  );
  await app.listen(paymentsCfg.port);
}

await bootstrap();
