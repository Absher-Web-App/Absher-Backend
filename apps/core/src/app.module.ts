import { type ExecutionContext, Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import {
  AppThrottlerGuard,
  JwtAuthGuard,
  REDIS,
  RedisThrottlerStorage,
  RolesGuard,
} from '@absher/common';
import { AdminModule } from './admin/admin.module.js';
import {
  AUTH_THROTTLE_BUCKET_KEY,
  type AuthThrottleBucket,
} from './auth/auth-throttle.decorator.js';
import { AuthModule } from './auth/auth.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { ChatModule } from './chat/chat.module.js';
import { authThrottleConfig } from './config/auth-throttle.config.js';
import { CoreModule } from './core.module.js';
import { HealthModule } from './health/health.module.js';
import { OffersModule } from './offers/offers.module.js';
import { PostsModule } from './posts/posts.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { ReviewsModule } from './reviews/reviews.module.js';
import { UsersModule } from './users/users.module.js';

const DEFAULT_THROTTLE_LIMIT = 120;
const DEFAULT_THROTTLE_TTL_MS = 60_000;

function resolveAuthThrottleBucket(
  context: ExecutionContext,
): AuthThrottleBucket | undefined {
  return (
    (Reflect.getMetadata(AUTH_THROTTLE_BUCKET_KEY, context.getHandler()) as
      AuthThrottleBucket | undefined) ??
    (Reflect.getMetadata(AUTH_THROTTLE_BUCKET_KEY, context.getClass()) as
      AuthThrottleBucket | undefined)
  );
}

function resolveAuthThrottlePolicy(
  bucket: AuthThrottleBucket | undefined,
  authThrottle: ConfigType<typeof authThrottleConfig>,
): { limit: number; ttl: number } {
  switch (bucket) {
    case 'refresh':
      return {
        limit: authThrottle.refreshLimit,
        ttl: authThrottle.refreshTtlMs,
      };
    case 'login':
      return {
        limit: authThrottle.loginIpLimit,
        ttl: authThrottle.loginIpTtlMs,
      };
    case 'register':
      return {
        limit: authThrottle.registerLimit,
        ttl: authThrottle.registerTtlMs,
      };
    case 'registerVerify':
      return {
        limit: authThrottle.registerVerifyLimit,
        ttl: authThrottle.registerOtpTtlMs,
      };
    case 'registerResend':
      return {
        limit: authThrottle.registerResendLimit,
        ttl: authThrottle.registerOtpTtlMs,
      };
    case 'passwordForgot':
      return {
        limit: authThrottle.passwordForgotLimit,
        ttl: authThrottle.passwordTtlMs,
      };
    case 'passwordVerify':
      return {
        limit: authThrottle.passwordVerifyLimit,
        ttl: authThrottle.passwordTtlMs,
      };
    case 'passwordReset':
      return {
        limit: authThrottle.passwordResetLimit,
        ttl: authThrottle.passwordTtlMs,
      };
    default:
      return {
        limit: DEFAULT_THROTTLE_LIMIT,
        ttl: DEFAULT_THROTTLE_TTL_MS,
      };
  }
}

@Module({
  imports: [
    CoreModule,
    ThrottlerModule.forRootAsync({
      inject: [REDIS, authThrottleConfig.KEY],
      useFactory: (
        redis: Redis,
        authThrottle: ConfigType<typeof authThrottleConfig>,
      ) => ({
        throttlers: [
          {
            name: 'default',
            ttl: (context: ExecutionContext) =>
              resolveAuthThrottlePolicy(
                resolveAuthThrottleBucket(context),
                authThrottle,
              ).ttl,
            limit: (context: ExecutionContext) =>
              resolveAuthThrottlePolicy(
                resolveAuthThrottleBucket(context),
                authThrottle,
              ).limit,
            blockDuration: 0,
          },
        ],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    HealthModule,
    UsersModule,
    CategoriesModule,
    ProvidersModule,
    AuthModule,
    PostsModule,
    ChatModule,
    OffersModule,
    ReviewsModule,
    AdminModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
