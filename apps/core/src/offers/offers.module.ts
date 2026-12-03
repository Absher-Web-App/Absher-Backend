import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  NOTIFICATIONS_QUEUE,
  PAYMENT_SETTLEMENTS_QUEUE,
} from '@absher/contracts';
import { ChatModule } from '../chat/chat.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { UsersModule } from '../users/users.module.js';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';
import { offersPaymentsConfig } from './offers-payments.config.js';
import { OffersController } from './offers.controller.js';
import { OffersService } from './offers.service.js';

@Module({
  imports: [
    ConfigModule.forFeature(offersPaymentsConfig),
    TypeOrmModule.forFeature([Offer, PostCancellation]),
    PostsModule,
    UsersModule,
    ProvidersModule,
    ChatModule,
    BullModule.registerQueue(
      { name: PAYMENT_SETTLEMENTS_QUEUE },
      { name: NOTIFICATIONS_QUEUE },
    ),
  ],
  controllers: [OffersController],
  providers: [OffersService],
  exports: [OffersService],
})
export class OffersModule {}
