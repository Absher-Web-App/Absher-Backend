import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import type { Repository } from 'typeorm';
import { REDIS } from '@absher/common';
import type { CreateCategoryDto } from './dto/create-category.dto.js';
import type { UpdateCategoryDto } from './dto/update-category.dto.js';
import { ServiceCategory } from './entities/service-category.entity.js';

const ACTIVE_CACHE_KEY = 'categories:active';

export function toCategoryResponse(
  category: ServiceCategory,
): CategoryResponseDto {
  const { id, nameAr, nameEn, slug, iconName, isActive } = category;
  return { id, nameAr, nameEn, slug, iconName, isActive };
}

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
  private readonly logger = new Logger(CategoriesService.name);

  constructor(
    @InjectRepository(ServiceCategory)
    private readonly categoriesRepo: Repository<ServiceCategory>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async listActive(): Promise<CategoryResponseDto[]> {
    try {
      const cached = await this.redis.get(ACTIVE_CACHE_KEY);
      if (cached !== null) {
        return JSON.parse(cached) as CategoryResponseDto[];
      }
    } catch (error) {
      this.logger.warn(`Categories cache read failed: ${String(error)}`);
    }

    const data = (
      await this.categoriesRepo.find({
        where: { isActive: true },
        order: { nameEn: 'ASC', id: 'ASC' },
      })
    ).map(toCategoryResponse);

    try {
      void this.redis
        .set(
          ACTIVE_CACHE_KEY,
          JSON.stringify(data),
          'EX',
          300 + Math.floor(Math.random() * 60),
        )
        .catch((error: unknown) =>
          this.logger.warn(`Categories cache write failed: ${String(error)}`),
        );
    } catch (error) {
      this.logger.warn(`Categories cache write failed: ${String(error)}`);
    }

    return data;
  }

  async create(dto: CreateCategoryDto): Promise<CategoryResponseDto> {
    const category = await this.categoriesRepo.save(
      this.categoriesRepo.create(dto),
    );
    await this.invalidateCache();
    return toCategoryResponse(category);
  }

  async update(
    id: string,
    dto: UpdateCategoryDto,
  ): Promise<CategoryResponseDto> {
    const category = await this.categoriesRepo.findOne({ where: { id } });
    if (!category) throw new NotFoundException('Category not found');
    const saved = await this.categoriesRepo.save(
      this.categoriesRepo.merge(category, dto),
    );
    await this.invalidateCache();
    return toCategoryResponse(saved);
  }

  async findAllForAdmin(): Promise<CategoryResponseDto[]> {
    return (
      await this.categoriesRepo.find({
        order: { nameEn: 'ASC', id: 'ASC' },
      })
    ).map(toCategoryResponse);
  }

  private async invalidateCache(): Promise<void> {
    try {
      await this.redis.del(ACTIVE_CACHE_KEY);
    } catch (error) {
      this.logger.warn(
        `Categories cache invalidation failed: ${String(error)}`,
      );
    }
  }

  async findActiveById(categoryId: string): Promise<ServiceCategory | null> {
    return this.categoriesRepo.findOne({
      where: { id: categoryId, isActive: true },
    });
  }
}
