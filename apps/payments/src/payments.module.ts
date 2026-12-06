import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import {
  AppThrottlerGuard,
  JwtAuthGuard,
  REDIS,
  RedisModule,
  RedisThrottlerStorage,
  RolesGuard,
} from '@absher/common';
import { PAYMENT_SETTLEMENTS_QUEUE } from '@absher/contracts';
import { JwtStrategy } from './auth/jwt.strategy.js';
import { databaseConfig } from './config/database.config.js';
import { envValidationSchema } from './config/env.validation.js';
import { jwtConfig } from './config/jwt.config.js';
import { paymentsConfig } from './config/payments.config.js';
import { redisConfig, redisQueueConfig } from './config/redis.config.js';
import { Payment } from './entities/payment.entity.js';
import { HealthModule } from './health/health.module.js';
import { InternalPaymentsController } from './internal-payments.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { SettlementsProcessor } from './settlements.processor.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
      load: [
        databaseConfig,
        redisConfig,
        redisQueueConfig,
        jwtConfig,
        paymentsConfig,
      ],
    }),
    RedisModule,
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        throttlers: [
          { name: 'default', ttl: 60_000, limit: 120, blockDuration: 0 },
        ],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
    TypeOrmModule.forRootAsync({
      inject: [databaseConfig.KEY],
      useFactory: (db: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres' as const,
        url: db.url,
        autoLoadEntities: true,
        synchronize: false,
        migrationsRun: false,
        maxQueryExecutionTime: 200,
        ssl: db.ssl
          ? {
              rejectUnauthorized: db.rejectUnauthorized,
              ...(db.ca ? { ca: db.ca } : {}),
            }
          : false,
      }),
    }),
    TypeOrmModule.forFeature([Payment]),
    BullModule.forRootAsync({
      inject: [redisQueueConfig.KEY],
      useFactory: (redis: ConfigType<typeof redisQueueConfig>) => ({
        connection: {
          host: redis.host,
          port: redis.port,
          username: redis.username,
          password: redis.password,
          db: redis.db,
          ...(redis.tls ? { tls: redis.tls } : {}),
        },
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnFail: false,
        },
      }),
    }),
    BullModule.registerQueue({ name: PAYMENT_SETTLEMENTS_QUEUE }),
    PassportModule.register({ defaultStrategy: 'jwt' }),
    HealthModule,
  ],
  controllers: [InternalPaymentsController, PaymentsController],
  providers: [
    PaymentsService,
    SettlementsProcessor,
    JwtStrategy,
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class PaymentsModule {}
