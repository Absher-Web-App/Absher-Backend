import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ServiceCategory } from './entities/service-category.entity.js';

export interface CategoryResponseDto {
  id: string;
  nameAr: string;
  nameEn: string;
  slug: string;
  iconName: string;
  isActive: boolean;
}

@Injectable()
export class CategoriesService {
  constructor(
    @InjectRepository(ServiceCategory)
    private readonly categoriesRepo: Repository<ServiceCategory>,
  ) {}

  async findActiveById(categoryId: string): Promise<ServiceCategory | null> {
    return this.categoriesRepo.findOne({
      where: { id: categoryId, isActive: true },
    });
  }
}
