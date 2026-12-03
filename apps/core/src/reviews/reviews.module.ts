import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  NOTIFICATIONS_QUEUE,
  PAYMENT_SETTLEMENTS_QUEUE,
} from '@absher/contracts';
import { ChatModule } from '../chat/chat.module.js';
import { OffersModule } from '../offers/offers.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { AdminNote } from './entities/admin-note.entity.js';
import { Review } from './entities/review.entity.js';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Review, AdminNote]),
    PostsModule,
    ProvidersModule,
    OffersModule,
    ChatModule,
    BullModule.registerQueue(
      { name: PAYMENT_SETTLEMENTS_QUEUE },
      { name: NOTIFICATIONS_QUEUE },
    ),
  ],
  controllers: [ReviewsController],
  providers: [ReviewsService],
  exports: [ReviewsService],
})
export class ReviewsModule {}
