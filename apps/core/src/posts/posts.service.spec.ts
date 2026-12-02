import { getQueueToken } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import { NOTIFICATIONS_QUEUE, type PostStatus } from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { UsersService } from '../users/users.service.js';
import { JobPost } from './entities/job-post.entity.js';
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
