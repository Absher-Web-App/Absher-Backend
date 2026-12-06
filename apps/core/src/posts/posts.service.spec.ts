import { getQueueToken } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { type EntityManager, QueryFailedError } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import { NOTIFICATIONS_QUEUE, type PostStatus } from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { UsersService } from '../users/users.service.js';
import { JobPost } from './entities/job-post.entity.js';
import type { CreatePostRequest } from './post-requests.dto.js';
import { PostsService } from './posts.service.js';

const owner: JwtPayload = {
  sub: 'owner',
  email: 'owner@example.com',
  role: 'client',
};
const assigned: JwtPayload = {
  sub: 'assigned',
  email: 'assigned@example.com',
  role: 'provider',
};
const stranger: JwtPayload = {
  sub: 'stranger',
  email: 'stranger@example.com',
  role: 'provider',
};
const statuses: PostStatus[] = [
  'open',
  'assigned',
  'on_the_way',
  'in_progress',
  'completed',
  'cancelled',
];

describe('Post response privacy', () => {
  let service: PostsService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PostsService,
        { provide: getRepositoryToken(JobPost), useValue: {} },
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: {} },
      ],
    }).compile();
    service = module.get(PostsService);
  });

  it.each(statuses)(
    'masks fields for the correct viewers while %s',
    (status) => {
      const post = Object.assign(new JobPost(), {
        status,
        clientId: owner.sub,
        assignedProviderId: assigned.sub,
        client: { phone: 'client phone' },
        assignedProvider: { phone: 'provider phone' },
        category: { id: 'category' },
        createdAt: new Date(0),
        maxPrice: '10.00',
        timingType: 'scheduled',
        exactAddress: 'Private address',
        latitude: '24.7',
        longitude: '46.7',
      });
      const disclosed = ['assigned', 'on_the_way', 'in_progress'].includes(
        status,
      );
      const hidden = {
        counterpartyPhone: null,
        exactAddress: null,
        latitude: null,
        longitude: null,
      };
      expect(service.toPostResponseDto(post, stranger, 2)).toMatchObject(
        hidden,
      );
      expect(service.toPostResponseDto(post, owner, 2)).toMatchObject({
        counterpartyPhone: disclosed ? 'provider phone' : null,
        exactAddress: 'Private address',
        latitude: 24.7,
        longitude: 46.7,
      });
      expect(
        service.toPostResponseDto(post, { ...stranger, role: 'admin' }, 2),
      ).toMatchObject(hidden);
      expect(service.toPostResponseDto(post, assigned, 2)).toMatchObject(
        disclosed
          ? {
              counterpartyPhone: 'client phone',
              exactAddress: 'Private address',
              latitude: 24.7,
              longitude: 46.7,
            }
          : hidden,
      );
    },
  );
});

describe('PostsService.reopen (Option B)', () => {
  let service: PostsService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PostsService,
        { provide: getRepositoryToken(JobPost), useValue: {} },
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: {} },
      ],
    }).compile();
    service = module.get(PostsService);
  });

  /** Records each conditional update and answers with the given row counts. */
  function fakeManager(affected: number[], post: Partial<JobPost> | null) {
    const updates: {
      fields: Partial<JobPost>;
      allowed: PostStatus[];
      condition?: string;
    }[] = [];
    const repo = {
      createQueryBuilder: () => {
        const update: (typeof updates)[number] = { fields: {}, allowed: [] };
        const qb = {
          update: () => qb,
          set: (fields: Partial<JobPost>) => {
            update.fields = fields;
            return qb;
          },
          where: (_sql: string, params: { allowed: PostStatus[] }) => {
            update.allowed = params.allowed;
            return qb;
          },
          andWhere: (condition: string) => {
            update.condition = condition;
            return qb;
          },
          execute: async () => {
            updates.push(update);
            return { affected: affected.shift() ?? 0 };
          },
        };
        return qb;
      },
      findOne: vi.fn(async () => post),
    };
    const manager = {
      getRepository: () => repo,
    } as unknown as EntityManager;
    return { manager, updates };
  }

  const unassigned = {
    assignedProviderId: null,
    assignedAt: null,
    departedAt: null,
    startedAt: null,
  };
  const notExpired = '(expires_at IS NULL OR expires_at > NOW())';
  const expiredAsap =
    "timing_type = 'asap' AND expires_at IS NOT NULL AND expires_at <= NOW()";

  it('reopens a non-expired assigned or on_the_way post without a new expiry', async () => {
    const { manager, updates } = fakeManager([1], { status: 'open' });

    await expect(service.reopen(manager, 'post')).resolves.toMatchObject({
      status: 'open',
    });
    expect(updates).toEqual([
      {
        fields: { status: 'open', ...unassigned },
        allowed: ['assigned', 'on_the_way'],
        condition: notExpired,
      },
    ]);
  });

  it('reopens an expired ASAP post with a future newExpiresAt', async () => {
    const newExpiresAt = new Date(Date.now() + 3600_000);
    const { manager, updates } = fakeManager([1], { status: 'open' });

    await service.reopen(manager, 'post', newExpiresAt);
    expect(updates).toEqual([
      {
        fields: { status: 'open', ...unassigned, expiresAt: newExpiresAt },
        allowed: ['assigned', 'on_the_way'],
        condition: "timing_type = 'asap'",
      },
    ]);
  });

  it('cancels an expired ASAP post when newExpiresAt is omitted', async () => {
    const { manager, updates } = fakeManager([0, 1], { status: 'cancelled' });

    await expect(service.reopen(manager, 'post')).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(updates).toHaveLength(2);
    expect(updates[0]!.condition).toBe(notExpired);
    expect(updates[1]).toEqual({
      fields: {
        status: 'cancelled',
        cancelledAt: expect.any(Date),
        ...unassigned,
      },
      allowed: ['assigned', 'on_the_way'],
      condition: expiredAsap,
    });
  });

  it('rejects newExpiresAt on a scheduled post with 409', async () => {
    const newExpiresAt = new Date(Date.now() + 3600_000);
    const { manager } = fakeManager([0], { status: 'assigned' });

    await expect(
      service.reopen(manager, 'post', newExpiresAt),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns 409 when neither update applies and 404 when the post is missing', async () => {
    await expect(
      service.reopen(fakeManager([0, 0], { status: 'open' }).manager, 'post'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.reopen(fakeManager([0, 0], null).manager, 'post'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a newExpiresAt that is not in the future without updating', async () => {
    const { manager, updates } = fakeManager([1], { status: 'open' });

    await expect(
      service.reopen(manager, 'post', new Date(Date.now() - 1000)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updates).toHaveLength(0);
  });
});

describe('PostsService.create idempotency', () => {
  let service: PostsService;
  let postsRepo: {
    create: ReturnType<typeof vi.fn>;
    save: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
    manager: { query: ReturnType<typeof vi.fn> };
  };
  let categoriesService: { findActiveById: ReturnType<typeof vi.fn> };
  let usersService: { getMe: ReturnType<typeof vi.fn> };

  const clientUser = {
    id: '11111111-1111-4111-8111-111111111111',
    isSuspended: false,
  };
  const category = {
    id: '22222222-2222-4222-8222-222222222222',
    nameAr: 'سباكة',
    nameEn: 'Plumbing',
    slug: 'plumbing',
    iconName: 'wrench',
    isActive: true,
  };
  const baseDto: CreatePostRequest = {
    categoryId: category.id,
    description: 'Repair leaking bathroom faucet',
    city: 'Damascus',
    area: 'Mazzeh',
    exactAddress: 'Street 10',
    latitude: 33.5,
    longitude: 36.25,
    maxPrice: 75,
    timingType: 'asap',
    expiresAt: '2099-01-01T12:00:00.000Z',
  };

  beforeEach(async () => {
    postsRepo = {
      create: vi.fn((data: Partial<JobPost>) =>
        Object.assign(new JobPost(), data),
      ),
      save: vi.fn(),
      findOne: vi.fn().mockResolvedValue(null),
      manager: { query: vi.fn().mockResolvedValue([]) },
    };
    categoriesService = {
      findActiveById: vi.fn().mockResolvedValue(category),
    };
    usersService = {
      getMe: vi.fn().mockResolvedValue(clientUser),
    };

    const module = await Test.createTestingModule({
      providers: [
        PostsService,
        { provide: getRepositoryToken(JobPost), useValue: postsRepo },
        { provide: CategoriesService, useValue: categoriesService },
        { provide: UsersService, useValue: usersService },
        { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: {} },
      ],
    }).compile();

    service = module.get(PostsService);
  });

  it('persists idempotencyKey and deterministic payload hash on new creation', async () => {
    postsRepo.save.mockImplementation(async (entity: JobPost) =>
      Object.assign(entity, {
        id: '33333333-3333-4333-8333-333333333333',
        createdAt: new Date('2026-12-06T08:00:00.000Z'),
      }),
    );

    const result = await service.create(owner, baseDto, 'key-1');

    expect(result.created).toBe(true);
    expect(result.post.id).toBe('33333333-3333-4333-8333-333333333333');
    expect(postsRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: clientUser.id,
        idempotencyKey: 'key-1',
        idempotencyPayloadHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    );
  });

  it('replays an existing post with created=false even if expiresAt has passed or category was deactivated', async () => {
    let stored: JobPost | null = null;
    postsRepo.save.mockImplementation(async (entity: JobPost) => {
      stored = Object.assign(entity, {
        id: '33333333-3333-4333-8333-333333333333',
        category,
        createdAt: new Date('2026-12-06T08:00:00.000Z'),
      });
      return stored;
    });

    const pastIso = new Date(Date.now() + 60_000).toISOString();
    const firstDto: CreatePostRequest = {
      ...baseDto,
      expiresAt: pastIso,
    };
    const first = await service.create(owner, firstDto, 'key-replay');
    expect(first.created).toBe(true);

    // Simulate replay after expiry and category deactivation, with equivalent formatting
    postsRepo.findOne.mockResolvedValue(stored);
    categoriesService.findActiveById.mockResolvedValue(null);
    postsRepo.manager.query.mockResolvedValue([
      { post_id: stored!.id, count: 2 },
    ]);

    const equivalentDto: CreatePostRequest = {
      ...firstDto,
      categoryId: firstDto.categoryId.toUpperCase(),
      expiresAt: pastIso.replace('.000Z', '+00:00'),
    };
    const replayed = await service.create(owner, equivalentDto, 'key-replay');

    expect(replayed.created).toBe(false);
    expect(replayed.post.id).toBe(first.post.id);
    expect(replayed.post.offersCount).toBe(2);
    expect(postsRepo.save).toHaveBeenCalledTimes(1);
    expect(categoriesService.findActiveById).toHaveBeenCalledTimes(1);
  });

  it('rejects a reused Idempotency-Key with different payload with 409 ConflictException', async () => {
    let stored: JobPost | null = null;
    postsRepo.save.mockImplementation(async (entity: JobPost) => {
      stored = Object.assign(entity, {
        id: '33333333-3333-4333-8333-333333333333',
        category,
        createdAt: new Date('2026-12-06T08:00:00.000Z'),
      });
      return stored;
    });

    await service.create(owner, baseDto, 'key-conflict');
    postsRepo.findOne.mockResolvedValue(stored);

    await expect(
      service.create(
        owner,
        { ...baseDto, maxPrice: baseDto.maxPrice + 10 },
        'key-conflict',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(postsRepo.save).toHaveBeenCalledTimes(1);
  });

  it('recovers from concurrent unique-index race (23505) and replays the winning post', async () => {
    let savedHash = '';
    postsRepo.create.mockImplementation((data: Partial<JobPost>) => {
      savedHash = data.idempotencyPayloadHash ?? '';
      return Object.assign(new JobPost(), data);
    });
    const winningPost = Object.assign(new JobPost(), {
      id: '44444444-4444-4444-8444-444444444444',
      clientId: clientUser.id,
      category,
      description: baseDto.description,
      city: baseDto.city,
      area: baseDto.area,
      exactAddress: baseDto.exactAddress,
      latitude: '33.500000',
      longitude: '36.250000',
      maxPrice: '75.00',
      timingType: 'asap',
      scheduledAt: null,
      expiresAt: new Date(baseDto.expiresAt!),
      status: 'open',
      idempotencyKey: 'key-race',
      createdAt: new Date('2026-12-06T08:00:00.000Z'),
    });

    postsRepo.findOne
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async () =>
        Object.assign(winningPost, { idempotencyPayloadHash: savedHash }),
      );
    postsRepo.save.mockRejectedValueOnce(
      new QueryFailedError('INSERT INTO job_posts', [], {
        code: '23505',
      } as unknown as Error),
    );

    const result = await service.create(owner, baseDto, 'key-race');

    expect(result.created).toBe(false);
    expect(result.post.id).toBe(winningPost.id);
    expect(postsRepo.findOne).toHaveBeenCalledTimes(2);
  });
});
