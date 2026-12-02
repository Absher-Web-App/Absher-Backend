import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { CategoriesModule } from '../categories/categories.module.js';
import { OffersModule } from '../offers/offers.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { ReviewsModule } from '../reviews/reviews.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

@Module({
  imports: [
    CategoriesModule,
    UsersModule,
    ProvidersModule,
    PostsModule,
    OffersModule,
    ReviewsModule,
    BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE }),
  ],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
