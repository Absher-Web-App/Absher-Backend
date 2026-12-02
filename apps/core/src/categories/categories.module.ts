import { Module } from '@nestjs/common';
import { RedisModule } from '@absher/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CategoriesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { ServiceCategory } from './entities/service-category.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([ServiceCategory]), RedisModule],
  controllers: [CategoriesController],
  providers: [CategoriesService],
  exports: [CategoriesService],
})
export class CategoriesModule {}
