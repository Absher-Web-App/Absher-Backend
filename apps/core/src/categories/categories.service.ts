import { Injectable, NotImplementedException } from '@nestjs/common';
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
    void this.categoriesRepo;
    void categoryId;
    throw new NotImplementedException(
      'TODO(BE-1): CategoriesService.findActiveById',
    );
  }
}
