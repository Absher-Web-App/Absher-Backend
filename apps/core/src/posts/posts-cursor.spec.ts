import { getQueueToken } from '@nestjs/bullmq';
import { BadRequestException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { UsersService } from '../users/users.service.js';
import { JobPost } from './entities/job-post.entity.js';
import { FilterPostsQueryDto } from './post-requests.dto.js';
import { PostsService } from './posts.service.js';

function queryMock() {
  return {
    innerJoinAndSelect: vi.fn().mockReturnThis(),
    leftJoinAndSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    addSelect: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    getRawAndEntities: vi.fn().mockResolvedValue({ entities: [], raw: [] }),
  };
}

describe('PostsService cursor validation', () => {
  let moduleRef: TestingModule;
  let service: PostsService;
  let qb: ReturnType<typeof queryMock>;
  const viewer = {
    sub: 'provider',
    email: 'provider@example.test',
    role: 'provider' as const,
  };
  const id = '11111111-1111-4111-8111-111111111111';
  const query = (timestamp: string) =>
    Object.assign(new FilterPostsQueryDto(), {
      cursor: Buffer.from(`newest|${timestamp}|${id}`).toString('base64url'),
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    qb = queryMock();
    moduleRef = await Test.createTestingModule({
      providers: [
        PostsService,
        {
          provide: getRepositoryToken(JobPost),
          useValue: { createQueryBuilder: () => qb },
        },
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(PostsService);
  });
  afterEach(async () => moduleRef.close());

  it.each([
    '2026-02-31T00:00:00.000000Z',
    '2025-02-29T00:00:00.000000Z',
    '2026-04-31T00:00:00.000000Z',
    '0000-01-01T00:00:00.000000Z',
    '2026-01-01T24:00:00.000000Z',
    '2026-13-01T00:00:00.000000Z',
    '2026-01-01T00:60:00.000000Z',
  ])('rejects invalid timestamp %s before executing SQL', async (timestamp) => {
    await expect(
      service.listOpen(viewer, query(timestamp)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(qb.getRawAndEntities).not.toHaveBeenCalled();
  });

  it.each(['2024-02-29T12:34:56.123456Z', '2026-01-01T00:00:00.000001Z'])(
    'preserves valid microsecond timestamp %s',
    async (timestamp) => {
      await expect(service.listOpen(viewer, query(timestamp))).resolves.toEqual(
        { data: [], nextCursor: null },
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('post.created_at < :value'),
        { value: timestamp, id },
      );
      expect(qb.getRawAndEntities).toHaveBeenCalledOnce();
    },
  );
});
