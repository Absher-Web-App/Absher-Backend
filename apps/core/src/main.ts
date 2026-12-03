import { ConfigService, type ConfigType } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { configureApp, parseTrustProxy } from '@absher/common';
import { AppModule } from './app.module.js';
import { attachRedisIoAdapter } from './chat/redis-io.adapter.js';
import { redisPubsubConfig } from './config/redis.config.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  const redisCfg = app.get<ConfigType<typeof redisPubsubConfig>>(
    redisPubsubConfig.KEY,
  );

  const corsOrigins = config
    .getOrThrow<string>('CORS_ORIGINS')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  configureApp(app, {
    corsOrigins,
    trustProxy: parseTrustProxy(config.get<string>('TRUST_PROXY')),
  });

  await attachRedisIoAdapter(app, {
    redis: redisCfg,
    corsOrigins,
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Absher Core API')
    .setDescription('Absher (أبشر) Reverse-Marketplace Core Service')
    .setVersion('1.0.0')
    .addBearerAuth()
    .addCookieAuth('absher_refresh_token', undefined, 'RefreshCookieAuth')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document);

  const port = config.getOrThrow<number>('PORT');
  await app.listen(port);
}

await bootstrap();
