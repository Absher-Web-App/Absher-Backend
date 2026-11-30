import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { notificationsEnvValidationSchema } from './config/env.validation.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: notificationsEnvValidationSchema,
    }),
  ],
  controllers: [NotificationsController],
  providers: [NotificationsService],
})
export class NotificationsModule {}
