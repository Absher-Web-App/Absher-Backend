import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CHAT_UNREAD_NOTIFICATIONS_QUEUE,
  NOTIFICATIONS_QUEUE,
} from '@absher/contracts';
import { jwtConfig } from '../config/jwt.config.js';
import { UsersModule } from '../users/users.module.js';
import { ChatUnreadProcessor } from './chat-unread.processor.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { Conversation } from './entities/conversation.entity.js';
import { Message } from './entities/message.entity.js';
import { RealtimeGateway } from './realtime.gateway.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Conversation, Message]),
    UsersModule,
    BullModule.registerQueue(
      { name: NOTIFICATIONS_QUEUE },
      {
        name: CHAT_UNREAD_NOTIFICATIONS_QUEUE,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: true,
          removeOnFail: false,
        },
      },
    ),
    JwtModule.registerAsync({
      inject: [jwtConfig.KEY],
      useFactory: (jwt: ConfigType<typeof jwtConfig>): JwtModuleOptions => ({
        secret: jwt.secret,
        signOptions: {
          expiresIn: jwt.expiresIn as NonNullable<
            JwtModuleOptions['signOptions']
          >['expiresIn'],
        },
      }),
    }),
  ],
  controllers: [ChatController],
  providers: [ChatService, ChatUnreadProcessor, RealtimeGateway],
  exports: [ChatService],
})
export class ChatModule {}
