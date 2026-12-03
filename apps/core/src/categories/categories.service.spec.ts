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
  const mockRedis = { get: vi.fn(), set: vi.fn(), eval: vi.fn() };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockRedis.get.mockImplementation(async (key: string) =>
      key.endsWith(':revision') ? 'rev' : null,
    );
    mockRedis.set.mockResolvedValue('OK');
    mockRedis.eval.mockResolvedValue(1);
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
    mockRedis.get.mockImplementation(async (key: string) =>
      key.endsWith(':revision') ? 'rev' : '[]',
    );
    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).not.toHaveBeenCalled();
  });

  it('reads Postgres when Redis GET fails and still returns data if SET fails', async () => {
    mockRedis.get.mockRejectedValue(new Error('offline'));
    mockRepo.find.mockResolvedValue([]);
    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).toHaveBeenCalledWith({
      where: { isActive: true },
      order: { nameEn: 'ASC', id: 'ASC' },
    });
    expect(mockRedis.eval).not.toHaveBeenCalled();
  });

  it('returns Postgres data when Redis CAS throws synchronously', async () => {
    mockRepo.find.mockResolvedValue([]);
    mockRedis.eval.mockImplementation(() => {
      throw new Error('offline');
    });

    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).toHaveBeenCalledWith({
      where: { isActive: true },
      order: { nameEn: 'ASC', id: 'ASC' },
    });
  });

  it('returns Postgres data when Redis CAS rejects asynchronously', async () => {
    mockRepo.find.mockResolvedValue([]);
    mockRedis.eval.mockRejectedValue(new Error('offline'));
    expect(await service.listActive()).toEqual([]);
    expect(mockRepo.find).toHaveBeenCalled();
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
    mockRedis.eval.mockRejectedValue(new Error('offline'));
    expect(await service.create(category)).toEqual(category);
    expect(mockRepo.save.mock.invocationCallOrder[0]).toBeLessThan(
      mockRedis.eval.mock.invocationCallOrder[0]!,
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

  it.each([
    [0, 300],
    [0.999999, 359],
  ])('bounds TTL jitter for random=%s', async (random, ttl) => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(random);
    try {
      mockRepo.find.mockResolvedValue([]);
      await service.listActive();
      expect(mockRedis.eval).toHaveBeenCalledWith(
        expect.any(String),
        2,
        'categories:active',
        'categories:active:revision',
        'rev',
        '[]',
        String(ttl),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('PATCH invalidates only after the database save resolves', async () => {
    let finishSave!: (value: object) => void;
    const category = { id: 'id', isActive: true };
    mockRepo.findOne.mockResolvedValue(category);
    mockRepo.merge.mockReturnValue({ ...category, isActive: false });
    mockRepo.save.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    const update = service.update('id', { isActive: false });
    await vi.waitFor(() => expect(mockRepo.save).toHaveBeenCalled());
    expect(mockRedis.eval).not.toHaveBeenCalled();
    finishSave({ ...category, isActive: false });
    await update;
    expect(mockRedis.eval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      'categories:active',
      'categories:active:revision',
      expect.any(String),
    );
  });

  it('prevents an old read from repopulating cache after PATCH invalidation', async () => {
    const category = {
      id: 'id',
      nameAr: 'خدمة',
      nameEn: 'Service',
      slug: 'service',
      iconName: 'tool',
      isActive: true,
    };
    let finishRead!: (value: object[]) => void;
    let cache: string | null = null;
    mockRepo.find.mockReturnValue(
      new Promise((resolve) => {
        finishRead = resolve;
      }),
    );
    let revision = 'rev';
    mockRedis.get.mockImplementation(async (key: string) =>
      key.endsWith(':revision') ? revision : cache,
    );
    mockRedis.eval.mockImplementation(
      async (
        script: string,
        _count: number,
        _cacheKey: string,
        _revisionKey: string,
        first: string,
        value?: string,
      ) => {
        if (script.includes("redis.call('DEL'")) {
          revision = first;
          cache = null;
          return 1;
        }
        if (revision === first) {
          cache = value!;
          return 1;
        }
        return 0;
      },
    );
    const read = service.listActive();
    await vi.waitFor(() => expect(mockRepo.find).toHaveBeenCalled());
    mockRepo.findOne.mockResolvedValue(category);
    mockRepo.merge.mockReturnValue({ ...category, isActive: false });
    mockRepo.save.mockResolvedValue({ ...category, isActive: false });
    await service.update('id', { isActive: false });
    expect(cache).toBeNull();
    finishRead([category]);
    await read;
    expect(cache).toBeNull();
    expect(revision).not.toBe('rev');
  });

  it('initializes a missing revision once and uses the resulting token', async () => {
    let revision: string | null = null;
    mockRedis.get.mockImplementation(async (key: string) =>
      key.endsWith(':revision') ? revision : null,
    );
    mockRedis.set.mockImplementation(async (_key: string, value: string) => {
      revision ??= value;
      return 'OK';
    });
    mockRepo.find.mockResolvedValue([]);
    await service.listActive();
    expect(mockRedis.set).toHaveBeenCalledWith(
      'categories:active:revision',
      expect.any(String),
      'NX',
    );
    expect(mockRedis.eval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      'categories:active',
      'categories:active:revision',
      revision,
      '[]',
      expect.any(String),
    );
  });

  it('uses the winning revision when initialization races with invalidation', async () => {
    let revisionReads = 0;
    mockRedis.get.mockImplementation(async (key: string) => {
      if (!key.endsWith(':revision')) return null;
      revisionReads += 1;
      return revisionReads === 1 ? null : 'newer-revision';
    });
    mockRedis.set.mockResolvedValue(null);
    mockRepo.find.mockResolvedValue([]);
    await service.listActive();
    expect(mockRedis.eval).toHaveBeenCalledWith(
      expect.any(String),
      2,
      'categories:active',
      'categories:active:revision',
      'newer-revision',
      '[]',
      expect.any(String),
    );
  });
});
