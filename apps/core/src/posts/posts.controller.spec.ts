import { BadRequestException, HttpStatus } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import type { JwtPayload } from '@absher/common';
import type { CreatePostRequest } from './post-requests.dto.js';
import type { PostResponse } from './post-responses.dto.js';
import { PostsController } from './posts.controller.js';
import { PostsService } from './posts.service.js';

describe('PostsController', () => {
  let controller: PostsController;
  const mockPostsService = {
    create: vi.fn(),
  };

  const client: JwtPayload = {
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'client@example.test',
    role: 'client',
  };

  const dto: CreatePostRequest = {
    categoryId: '22222222-2222-4222-8222-222222222222',
    description: 'Fix leaking kitchen sink pipe',
    city: 'Damascus',
    area: 'Mazzeh',
    maxPrice: 120,
    timingType: 'asap',
    expiresAt: '2099-01-01T12:00:00.000Z',
  };

  const makePostResponse = (): PostResponse => ({
    id: '33333333-3333-4333-8333-333333333333',
    clientId: client.sub,
    assignedProviderId: null,
    category: {
      id: dto.categoryId,
      nameAr: 'سباكة',
      nameEn: 'Plumbing',
      slug: 'plumbing',
      iconName: 'wrench',
      isActive: true,
    },
    description: dto.description,
    city: dto.city,
    area: dto.area,
    exactAddress: null,
    latitude: null,
    longitude: null,
    counterpartyPhone: null,
    maxPrice: 120,
    timingType: 'asap',
    scheduledAt: null,
    expiresAt: dto.expiresAt ?? null,
    status: 'open',
    isExpired: false,
    offersCount: 0,
    assignedAt: null,
    departedAt: null,
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: '2026-12-06T08:00:00.000Z',
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [PostsController],
      providers: [{ provide: PostsService, useValue: mockPostsService }],
    }).compile();

    controller = moduleRef.get(PostsController);
  });

  it('creates a post without Idempotency-Key and sets 201 Created + Location', async () => {
    const res = {
      status: vi.fn(),
      location: vi.fn(),
    } as unknown as Response;
    const post = makePostResponse();
    mockPostsService.create.mockResolvedValue({ post, created: true });

    const result = await controller.create(client, dto, undefined, res);

    expect(mockPostsService.create).toHaveBeenCalledWith(
      client,
      dto,
      undefined,
    );
    expect(res.status).toHaveBeenCalledWith(HttpStatus.CREATED);
    expect(res.location).toHaveBeenCalledWith(`/v1/posts/${post.id}`);
    expect(result).toBe(post);
  });

  it('trims Idempotency-Key and sets 200 OK + Location on replay', async () => {
    const res = {
      status: vi.fn(),
      location: vi.fn(),
    } as unknown as Response;
    const post = makePostResponse();
    mockPostsService.create.mockResolvedValue({ post, created: false });

    const result = await controller.create(
      client,
      dto,
      '  44444444-4444-4444-8444-444444444444  ',
      res,
    );

    expect(mockPostsService.create).toHaveBeenCalledWith(
      client,
      dto,
      '44444444-4444-4444-8444-444444444444',
    );
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(res.location).toHaveBeenCalledWith(`/v1/posts/${post.id}`);
    expect(result).toBe(post);
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['over 255 characters', 'k'.repeat(256)],
    ['NUL character', 'abc\0def'],
    ['newline control character', 'abc\ndef'],
    ['repeated headers', ['key-1', 'key-2']],
  ])(
    'rejects invalid Idempotency-Key (%s) with 400 VALIDATION_FAILED',
    async (_label, headerValue) => {
      const res = {
        status: vi.fn(),
        location: vi.fn(),
      } as unknown as Response;

      await expect(
        controller.create(client, dto, headerValue, res),
      ).rejects.toMatchObject({
        constructor: BadRequestException,
        response: expect.objectContaining({
          code: 'VALIDATION_FAILED',
          details: [
            expect.objectContaining({
              field: 'Idempotency-Key',
            }),
          ],
        }),
      });
      expect(mockPostsService.create).not.toHaveBeenCalled();
    },
  );
});
