import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { REDIS } from '@absher/common';
import { CategoriesService } from './categories.service.js';
import { ServiceCategory } from './entities/service-category.entity.js';

describe('CategoriesService', () => {
  let service: CategoriesService;
  const mockRepo = {
    findOne: vi.fn(),
    find: vi.fn(),
    create: vi.fn(),
    save: vi.fn(),
    merge: vi.fn(),
  };
  const mockRedis = { get: vi.fn(), set: vi.fn(), del: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue('OK');
    mockRedis.del.mockResolvedValue(1);
    const moduleRef = await Test.createTestingModule({
      providers: [
        CategoriesService,
        {
          provide: getRepositoryToken(ServiceCategory),
          useValue: mockRepo,
        },
        { provide: REDIS, useValue: mockRedis },
      ],
    }).compile();

    service = moduleRef.get(CategoriesService);
  });

  it('returns active category matching id and isActive=true', async () => {
    const category: ServiceCategory = {
      id: '11111111-1111-4111-8111-111111111101',
      nameAr: 'غسيل سيارة',
      nameEn: 'Car Wash',
      slug: 'car-wash',
      iconName: 'car',
      isActive: true,
    };
    mockRepo.findOne.mockResolvedValue(category);

    const result = await service.findActiveById(category.id);

    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: { id: category.id, isActive: true },
    });
    expect(result).toEqual(category);
  });

  it('returns null when category is inactive or missing', async () => {
    mockRepo.findOne.mockResolvedValue(null);

    const result = await service.findActiveById(
      '11111111-1111-4111-8111-111111111999',
    );

    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: {
        id: '11111111-1111-4111-8111-111111111999',
        isActive: true,
      },
    });
    expect(result).toBeNull();
  });

  it('uses cached active list without querying Postgres', async () => {
    mockRedis.get.mockResolvedValue('[]');
    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).not.toHaveBeenCalled();
  });

  it('reads Postgres when Redis GET fails and still returns data if SET fails', async () => {
    mockRedis.get.mockRejectedValue(new Error('offline'));
    mockRedis.set.mockRejectedValue(new Error('offline'));
    mockRepo.find.mockResolvedValue([]);
    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).toHaveBeenCalledWith({
      where: { isActive: true },
      order: { nameEn: 'ASC', id: 'ASC' },
    });
    expect(mockRedis.set).toHaveBeenCalledWith(
      'categories:active',
      '[]',
      'EX',
      expect.any(Number),
    );
  });

  it('returns Postgres data when Redis SET throws synchronously', async () => {
    mockRepo.find.mockResolvedValue([]);
    mockRedis.set.mockImplementation(() => {
      throw new Error('offline');
    });

    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).toHaveBeenCalledWith({
      where: { isActive: true },
      order: { nameEn: 'ASC', id: 'ASC' },
    });
  });

  it('saves before invalidating and tolerates DEL failure', async () => {
    const category = {
      id: '11111111-1111-4111-8111-111111111101',
      nameAr: 'تسوق',
      nameEn: 'Shopping',
      slug: 'shopping',
      iconName: 'cart',
      isActive: true,
    };
    mockRepo.create.mockReturnValue(category);
    mockRepo.save.mockResolvedValue(category);
    mockRedis.del.mockRejectedValue(new Error('offline'));
    expect(await service.create(category)).toEqual(category);
    expect(mockRepo.save.mock.invocationCallOrder[0]).toBeLessThan(
      mockRedis.del.mock.invocationCallOrder[0]!,
    );
  });

  it('queries all categories directly for Admin', async () => {
    mockRepo.find.mockResolvedValue([]);
    expect(await service.findAllForAdmin()).toEqual([]);
    expect(mockRepo.find).toHaveBeenCalledWith({
      order: { nameEn: 'ASC', id: 'ASC' },
    });
    expect(mockRedis.get).not.toHaveBeenCalled();
  });
});
