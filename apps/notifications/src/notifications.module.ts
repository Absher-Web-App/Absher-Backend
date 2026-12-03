import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtAuthGuard, RedisModule, RolesGuard } from '@absher/common';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { Notification } from './entities/notification.entity.js';
import { HealthController } from './health.controller.js';
import {
  createMailpitTransport,
  createMailTransport,
  MAILER,
  MAILPIT_MAILER,
  MailerService,
} from './mailer.service.js';
import { NotificationsJwtStrategy } from './notifications-jwt.strategy.js';
import {
  notificationsConfig,
  notificationsEnv,
  smtpConfig,
} from './notifications.config.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';
import { RealtimeEmitterService } from './realtime-emitter.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: notificationsEnv,
      load: [notificationsConfig, smtpConfig],
    }),
    RedisModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    TerminusModule,
    TypeOrmModule.forRootAsync({
      inject: [notificationsConfig.KEY],
      useFactory: (config: ConfigType<typeof notificationsConfig>) => ({
        type: 'postgres' as const,
        url: config.dbUrl,
        ssl: config.ssl,
        autoLoadEntities: true,
        synchronize: false,
        migrationsRun: false,
        maxQueryExecutionTime: 200,
      }),
    }),
    TypeOrmModule.forFeature([Notification]),
    BullModule.forRootAsync({
      inject: [notificationsConfig.KEY],
      useFactory: (config: ConfigType<typeof notificationsConfig>) => ({
        connection: { url: config.redisQueueUrl },
      }),
    }),
    BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE }),
  ],
  controllers: [HealthController, NotificationsController],
  providers: [
    NotificationsService,
    NotificationsJwtStrategy,
    NotificationsProcessor,
    RealtimeEmitterService,
    MailerService,
    {
      provide: MAILER,
      inject: [smtpConfig.KEY],
      useFactory: createMailTransport,
    },
    {
      provide: MAILPIT_MAILER,
      inject: [smtpConfig.KEY],
      useFactory: createMailpitTransport,
    },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class NotificationsModule {}
