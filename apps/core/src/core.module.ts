import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RedisModule } from '@absher/common';
import { authThrottleConfig } from './config/auth-throttle.config.js';
import { chatConfig } from './config/chat.config.js';
import { databaseConfig } from './config/database.config.js';
import { envValidationSchema } from './config/env.validation.js';
import { jwtConfig } from './config/jwt.config.js';
import {
  redisConfig,
  redisPubsubConfig,
  redisQueueConfig,
} from './config/redis.config.js';
import { uploadConfig } from './config/upload.config.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
      load: [
        databaseConfig,
        jwtConfig,
        authThrottleConfig,
        redisConfig,
        redisQueueConfig,
        redisPubsubConfig,
        uploadConfig,
        chatConfig,
      ],
    }),
    RedisModule,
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
          removeOnComplete: 1000,
          removeOnFail: false,
        },
      }),
    }),
  ],
})
export class CoreModule {}
