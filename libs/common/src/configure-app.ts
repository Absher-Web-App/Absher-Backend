import { type INestApplication, ValidationPipe } from '@nestjs/common';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { TrustProxySetting } from './config-helpers.js';
import { HttpErrorFilter } from './http-error.filter.js';
import { TimingInterceptor } from './timing.interceptor.js';
import { validationExceptionFactory } from './validation-exception.factory.js';

export interface ConfigureAppOptions {
  excludePrefix?: string[];
  corsOrigins?: string[];
  trustProxy?: TrustProxySetting;
}

export function configureApp(
  app: INestApplication,
  options: ConfigureAppOptions = {},
): INestApplication {
  const adapter = app.getHttpAdapter() as
    | { getInstance?: () => { set?: (key: string, val: unknown) => void } }
    | undefined;
  const instance = adapter?.getInstance?.();
  if (instance && typeof instance.set === 'function') {
    instance.set('trust proxy', options.trustProxy ?? 'uniquelocal');
  }

  app.setGlobalPrefix('v1', { exclude: options.excludePrefix ?? [] });
  app.use(helmet());
  app.use(compression());
  app.use(cookieParser());
  app.enableCors({
    origin: options.corsOrigins?.length
      ? options.corsOrigins
      : ['http://localhost:5173', 'http://localhost:3000'],
    credentials: true,
    exposedHeaders: ['Retry-After'],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );
  app.useGlobalFilters(new HttpErrorFilter());
  app.useGlobalInterceptors(new TimingInterceptor());
  app.enableShutdownHooks();
  return app;
}
