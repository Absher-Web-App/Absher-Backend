import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import { REDIS } from '@absher/common';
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
    BullModule.registerQueueAsync({
      name: NOTIFICATIONS_QUEUE,
      inject: [REDIS],
      useFactory: (redis: Redis) => ({ connection: redis }),
    }),
  ],
  controllers: [PostsController],
  providers: [PostsService, PostNotificationRelay],
  exports: [PostsService],
})
export class PostsModule {}
