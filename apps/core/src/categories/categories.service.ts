import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import type { Repository } from 'typeorm';
import { REDIS } from '@absher/common';
import type { CreateCategoryDto } from './dto/create-category.dto.js';
import type { UpdateCategoryDto } from './dto/update-category.dto.js';
import { ServiceCategory } from './entities/service-category.entity.js';

const ACTIVE_CACHE_KEY = 'categories:active';
const REVISION_KEY = 'categories:active:revision';
const POPULATE_IF_CURRENT = `
if redis.call('GET', KEYS[2]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0`;
const INVALIDATE_WITH_REVISION = `
redis.call('SET', KEYS[2], ARGV[1])
redis.call('DEL', KEYS[1])
return 1`;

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
    let revision: string | null = null;
    try {
      const cached = await this.redis.get(ACTIVE_CACHE_KEY);
      if (cached !== null) {
        return JSON.parse(cached) as CategoryResponseDto[];
      }
      revision = await this.readOrInitializeRevision();
    } catch (error) {
      this.logger.warn(`Categories cache read failed: ${String(error)}`);
    }

    const data = (
      await this.categoriesRepo.find({
        where: { isActive: true },
        order: { nameEn: 'ASC', id: 'ASC' },
      })
    ).map(toCategoryResponse);

    if (revision !== null) {
      try {
        void this.redis
          .eval(
            POPULATE_IF_CURRENT,
            2,
            ACTIVE_CACHE_KEY,
            REVISION_KEY,
            revision,
            JSON.stringify(data),
            String(300 + Math.floor(Math.random() * 60)),
          )
          .catch((error: unknown) =>
            this.logger.warn(`Categories cache write failed: ${String(error)}`),
          );
      } catch (error) {
        this.logger.warn(`Categories cache write failed: ${String(error)}`);
      }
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
      await this.redis.eval(
        INVALIDATE_WITH_REVISION,
        2,
        ACTIVE_CACHE_KEY,
        REVISION_KEY,
        randomUUID(),
      );
    } catch (error) {
      this.logger.warn(
        `Categories cache invalidation failed: ${String(error)}`,
      );
    }
  }

  private async readOrInitializeRevision(): Promise<string> {
    let revision = await this.redis.get(REVISION_KEY);
    if (revision === null) {
      await this.redis.set(REVISION_KEY, randomUUID(), 'NX');
      revision = await this.redis.get(REVISION_KEY);
    }
    if (revision === null) throw new Error('Categories revision unavailable');
    return revision;
  }

  async findActiveById(categoryId: string): Promise<ServiceCategory | null> {
    return this.categoriesRepo.findOne({
      where: { id: categoryId, isActive: true },
    });
  }
}
