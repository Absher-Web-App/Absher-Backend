import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { CategoriesModule } from '../categories/categories.module.js';
import { UsersModule } from '../users/users.module.js';
import { JobPost } from './entities/job-post.entity.js';
import { PostsController } from './posts.controller.js';
import { PostNotificationRelay } from './post-notification-relay.service.js';
import { PostsService } from './posts.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([JobPost]),
    UsersModule,
    CategoriesModule,
    BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE }),
  ],
  controllers: [PostsController],
  providers: [PostsService, PostNotificationRelay],
  exports: [PostsService],
})
export class PostsModule {}
