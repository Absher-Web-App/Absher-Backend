import { getQueueToken } from '@nestjs/bullmq';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  NotFoundException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import {
  NOTIFICATIONS_QUEUE,
  PAYMENT_SETTLEMENTS_QUEUE,
} from '@absher/contracts';
import type { JobPost } from '../posts/entities/job-post.entity.js';
import { ChatService } from '../chat/chat.service.js';
import { PostsService } from '../posts/posts.service.js';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { ProvidersService } from '../providers/providers.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';
import { offersPaymentsConfig } from './offers-payments.config.js';
import { OffersService } from './offers.service.js';

describe('OffersService', () => {
  let service: OffersService;
  const originalFetch = globalThis.fetch;

  const clientViewer: JwtPayload = {
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'client@example.test',
    role: 'client',
  };

  const providerViewer: JwtPayload = {
    sub: '33333333-3333-4333-8333-333333333333',
    email: 'provider@example.test',
    role: 'provider',
  };

  const postId = '22222222-2222-4222-8222-222222222222';
  const offerId = '44444444-4444-4444-8444-444444444444';
  const holdId = '55555555-5555-4555-8555-555555555555';

  const makeUser = (overrides: Partial<User> = {}): User =>
    ({
      id: providerViewer.sub,
      fullName: 'Sara Provider',
      email: 'provider@example.test',
      phone: '+963900000002',
      passwordHash: 'hash',
      refreshTokenHash: null,
      refreshTokenExpiresAt: null,
      role: 'provider',
      city: 'Damascus',
      avatarUrl: null,
      isSuspended: false,
      createdAt: new Date('2026-11-29T08:00:00.000Z'),
      ...overrides,
    }) as User;

  const makeClientUser = (): User =>
    makeUser({
      id: clientViewer.sub,
      fullName: 'Ali Client',
      email: 'client@example.test',
      phone: '+963900000001',
      role: 'client',
    });

  const makeProfile = (
    overrides: Partial<ProviderProfile> = {},
  ): ProviderProfile =>
    ({
      id: '55555555-5555-4555-8555-555555555555',
      userId: providerViewer.sub,
      bio: 'Fast and reliable',
      verificationStatus: 'verified',
      idDocumentUrl: null,
      verificationRejectionReason: null,
      avgRating: '4.85',
      completedJobsCount: 12,
      updatedAt: new Date('2026-11-29T09:00:00.000Z'),
      ...overrides,
    }) as ProviderProfile;

  const makePost = (overrides: Partial<JobPost> = {}): JobPost =>
    ({
      id: postId,
      clientId: clientViewer.sub,
      categoryId: '66666666-6666-4666-8666-666666666666',
      category: {
        id: '66666666-6666-4666-8666-666666666666',
        nameAr: 'غسيل سيارة',
        nameEn: 'Car Wash',
        slug: 'car-wash',
        iconName: 'car',
        isActive: true,
      },
      assignedProviderId: null,
      assignedProvider: null,
      description: 'Wash my car',
      city: 'Damascus',
      area: 'Al-Malki',
      exactAddress: 'Tower B',
      latitude: '33.513807',
      longitude: '36.276528',
      maxPrice: '80.00',
      timingType: 'asap',
      scheduledAt: null,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      status: 'open',
      assignedAt: null,
      departedAt: null,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: new Date('2026-11-29T09:30:00.000Z'),
      ...overrides,
    }) as JobPost;

  const makeOffer = (overrides: Partial<Offer> = {}): Offer =>
    ({
      id: offerId,
      postId,
      providerId: providerViewer.sub,
      provider: makeUser(),
      offeredPrice: '65.00',
      note: 'On my way',
      status: 'pending',
      createdAt: new Date('2026-11-29T10:00:00.000Z'),
      ...overrides,
    }) as Offer;

  const makeCancellation = (
    overrides: Partial<PostCancellation> = {},
  ): PostCancellation =>
    ({
      id: '88888888-8888-4888-8888-888888888888',
      postId,
      offerId,
      clientId: clientViewer.sub,
      providerId: providerViewer.sub,
      client: makeClientUser(),
      provider: makeUser(),
      postStatusAtCancel: 'on_the_way',
      reason: 'Provider delayed by 30 minutes',
      adminStatus: 'unread',
      adminActionLog: null,
      createdAt: new Date('2026-11-29T11:00:00.000Z'),
      ...overrides,
    }) as PostCancellation;

  const mockOffersQb = {
    innerJoinAndSelect: vi.fn().mockReturnThis(),
    leftJoinAndSelect: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    addSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    groupBy: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    execute: vi.fn(),
    getManyAndCount: vi.fn(),
    getRawMany: vi.fn(),
  };

  const mockCancellationsQb = {
    innerJoinAndSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    getManyAndCount: vi.fn(),
  };

  const mockOffersRepo = {
    create: vi.fn((data: Partial<Offer>) => data),
    save: vi.fn(),
    update: vi.fn(),
    findOne: vi.fn(),
    createQueryBuilder: vi.fn(() => mockOffersQb),
  };

  const mockCancellationsRepo = {
    create: vi.fn((data: Partial<PostCancellation>) => data),
    save: vi.fn(),
    findOne: vi.fn(),
    count: vi.fn(),
    createQueryBuilder: vi.fn(() => mockCancellationsQb),
  };

  const mockManager = {
    getRepository: vi.fn((entity: unknown) =>
      entity === PostCancellation ? mockCancellationsRepo : mockOffersRepo,
    ),
  };

  const mockDataSource = {
    transaction: vi.fn(
      async <T>(cb: (manager: typeof mockManager) => Promise<T>) =>
        cb(mockManager),
    ),
  };

  const mockPostsService = {
    findById: vi.fn(),
    cancelIfOpen: vi.fn(),
    markAssigned: vi.fn(),
    reopen: vi.fn(),
    toPostResponseDto: vi.fn(),
  };

  const mockUsersService = {
    findById: vi.fn(),
  };

  const mockProvidersService = {
    isVerified: vi.fn(),
    findByUserId: vi.fn(),
    findByUserIds: vi.fn(),
  };

  const mockSettlementsQueue = {
    add: vi.fn(),
  };

  const mockNotificationsQueue = {
    add: vi.fn(),
  };

  const mockChatService = {
    openForOffer: vi.fn().mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
      offerId,
      postId,
      clientId: clientViewer.sub,
      providerId: providerViewer.sub,
      status: 'active',
      createdAt: new Date('2026-11-29T10:05:00.000Z'),
    }),
    notifyConversationOpened: vi.fn(),
    closeForOffer: vi.fn().mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
      offerId,
      postId,
      clientId: clientViewer.sub,
      providerId: providerViewer.sub,
      status: 'closed',
      closedReason: 'cancelled',
      closedAt: new Date('2026-11-29T11:00:00.000Z'),
    }),
    notifyConversationClosed: vi.fn(),
  };

  const fetchMock = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    mockOffersRepo.createQueryBuilder.mockReturnValue(mockOffersQb);
    mockCancellationsRepo.createQueryBuilder.mockReturnValue(
      mockCancellationsQb,
    );
    mockManager.getRepository.mockImplementation((entity: unknown) =>
      entity === PostCancellation ? mockCancellationsRepo : mockOffersRepo,
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        OffersService,
        { provide: getRepositoryToken(Offer), useValue: mockOffersRepo },
        {
          provide: getRepositoryToken(PostCancellation),
          useValue: mockCancellationsRepo,
        },
        { provide: DataSource, useValue: mockDataSource },
        { provide: PostsService, useValue: mockPostsService },
        { provide: UsersService, useValue: mockUsersService },
        { provide: ProvidersService, useValue: mockProvidersService },
        { provide: ChatService, useValue: mockChatService },
        {
          provide: getQueueToken(PAYMENT_SETTLEMENTS_QUEUE),
          useValue: mockSettlementsQueue,
        },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: mockNotificationsQueue,
        },
        {
          provide: offersPaymentsConfig.KEY,
          useValue: {
            paymentsServiceUrl: 'http://payments:3002',
            internalApiKey: 'test-internal-api-key-value',
          },
        },
      ],
    }).compile();

    service = moduleRef.get(OffersService);
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  describe('cancelOpenPost', () => {
    it('cancels an open post and rejects all pending offers in one transaction', async () => {
      const openPost = makePost();
      const cancelledPost = makePost({
        status: 'cancelled',
        cancelledAt: new Date('2026-11-29T10:15:00.000Z'),
      });
      const mappedPost = { id: postId, status: 'cancelled' };

      mockPostsService.findById.mockResolvedValue(openPost);
      mockPostsService.cancelIfOpen.mockResolvedValue(cancelledPost);
      mockOffersRepo.update.mockResolvedValue({ affected: 2 });
      mockPostsService.toPostResponseDto.mockReturnValue(mappedPost);

      const result = await service.cancelOpenPost(postId, clientViewer);

      expect(mockPostsService.cancelIfOpen).toHaveBeenCalledWith(
        mockManager,
        postId,
      );
      expect(mockOffersRepo.update).toHaveBeenCalledWith(
        { postId, status: 'pending' },
        { status: 'rejected' },
      );
      expect(result).toEqual(mappedPost);
    });

    it('throws 404 when caller does not own the post', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({ clientId: '99999999-9999-4999-8999-999999999999' }),
      );

      await expect(
        service.cancelOpenPost(postId, clientViewer),
      ).rejects.toThrow(NotFoundException);
      expect(mockPostsService.cancelIfOpen).not.toHaveBeenCalled();
    });

    it('throws 409 when post is not open', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({ status: 'assigned' }),
      );

      await expect(
        service.cancelOpenPost(postId, clientViewer),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('createOffer', () => {
    it('rejects unverified providers with 403 Forbidden', async () => {
      mockUsersService.findById.mockResolvedValue(makeUser());
      mockProvidersService.isVerified.mockResolvedValue(false);

      await expect(
        service.createOffer(postId, providerViewer, { offeredPrice: 65 }),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPostsService.findById).not.toHaveBeenCalled();
    });

    it('rejects suspended providers with 403 Forbidden', async () => {
      mockUsersService.findById.mockResolvedValue(
        makeUser({ isSuspended: true }),
      );
      mockProvidersService.isVerified.mockResolvedValue(true);

      await expect(
        service.createOffer(postId, providerViewer, { offeredPrice: 65 }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects expired ASAP post with 409 Conflict and performs zero writes', async () => {
      mockUsersService.findById.mockResolvedValue(makeUser());
      mockProvidersService.isVerified.mockResolvedValue(true);
      mockPostsService.findById.mockResolvedValue(
        makePost({ expiresAt: new Date(Date.now() - 60_000) }),
      );

      await expect(
        service.createOffer(postId, providerViewer, { offeredPrice: 65 }),
      ).rejects.toThrow(ConflictException);
      expect(mockOffersRepo.save).not.toHaveBeenCalled();
    });

    it('rejects offeredPrice > maxPrice including numeric-string comparison ("100" > "80.00")', async () => {
      mockUsersService.findById.mockResolvedValue(makeUser());
      mockProvidersService.isVerified.mockResolvedValue(true);
      mockPostsService.findById.mockResolvedValue(
        makePost({ maxPrice: '80.00' }),
      );

      await expect(
        service.createOffer(postId, providerViewer, { offeredPrice: 100 }),
      ).rejects.toThrow(BadRequestException);
      expect(mockOffersRepo.save).not.toHaveBeenCalled();
    });

    it('blocks previously cancelled provider on the same post (UX-7) with 409 Conflict', async () => {
      mockUsersService.findById.mockResolvedValue(makeUser());
      mockProvidersService.isVerified.mockResolvedValue(true);
      mockPostsService.findById.mockResolvedValue(makePost());
      mockCancellationsRepo.findOne.mockResolvedValue({
        id: '77777777-7777-4777-8777-777777777777',
      });

      await expect(
        service.createOffer(postId, providerViewer, { offeredPrice: 65 }),
      ).rejects.toThrow(ConflictException);
      expect(mockOffersRepo.save).not.toHaveBeenCalled();
    });

    it('saves offer and enqueues offer.created notification, surviving queue failures', async () => {
      mockUsersService.findById
        .mockResolvedValueOnce(makeUser())
        .mockResolvedValueOnce(makeClientUser());
      mockProvidersService.isVerified.mockResolvedValue(true);
      mockPostsService.findById.mockResolvedValue(makePost());
      mockCancellationsRepo.findOne.mockResolvedValue(null);
      mockOffersRepo.save.mockResolvedValue(makeOffer());
      mockProvidersService.findByUserId.mockResolvedValue(makeProfile());
      mockNotificationsQueue.add.mockRejectedValue(
        new Error('Redis unavailable'),
      );

      const result = await service.createOffer(postId, providerViewer, {
        offeredPrice: 65,
        note: '  On my way  ',
      });

      expect(mockOffersRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          offeredPrice: '65.00',
          note: 'On my way',
          status: 'pending',
        }),
      );
      expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
        'offer.created',
        expect.objectContaining({
          type: 'offer.created',
          recipientUserId: clientViewer.sub,
          postId,
          amount: 65,
        }),
        expect.objectContaining({ jobId: expect.stringMatching(/^notify-/) }),
      );
      expect(result).toEqual({
        id: offerId,
        postId,
        provider: {
          id: providerViewer.sub,
          fullName: 'Sara Provider',
          city: 'Damascus',
          avatarUrl: null,
          bio: 'Fast and reliable',
          verificationStatus: 'verified',
          avgRating: 4.85,
          completedJobsCount: 12,
        },
        offeredPrice: 65,
        note: 'On my way',
        status: 'pending',
        createdAt: '2026-11-29T10:00:00.000Z',
      });
    });
  });

  describe('listPostOffers', () => {
    it('throws 404 when caller is not the post owner', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({ clientId: '99999999-9999-4999-8999-999999999999' }),
      );

      await expect(
        service.listPostOffers(postId, clientViewer, {
          sort: 'offeredPriceAsc',
          page: 1,
          limit: 20,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('applies whitelisted sort, pagination, and omits provider phone/email', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersQb.getManyAndCount.mockResolvedValue([[makeOffer()], 1]);
      mockProvidersService.findByUserIds.mockResolvedValue(
        new Map([[providerViewer.sub, makeProfile()]]),
      );

      const result = await service.listPostOffers(postId, clientViewer, {
        sort: 'ratingDesc',
        page: 2,
        limit: 10,
      });

      expect(mockOffersQb.orderBy).toHaveBeenCalledWith(
        'pp.avg_rating',
        'DESC',
        'NULLS LAST',
      );
      expect(mockOffersQb.skip).toHaveBeenCalledWith(10);
      expect(mockOffersQb.take).toHaveBeenCalledWith(10);
      expect(result.data[0].provider).not.toHaveProperty('phone');
      expect(result.data[0].provider).not.toHaveProperty('email');
      expect(result.total).toBe(1);
    });
  });

  describe('listMyOffers', () => {
    it('maps offers with batched active offerCounts and PostsService.toPostResponseDto', async () => {
      const offer = makeOffer({ post: makePost() });
      const mappedPost = { id: postId, status: 'open', offersCount: 3 };
      mockOffersQb.getManyAndCount.mockResolvedValue([[offer], 1]);
      mockProvidersService.findByUserId.mockResolvedValue(makeProfile());
      mockOffersQb.getRawMany.mockResolvedValue([{ postId, count: 3 }]);
      mockPostsService.toPostResponseDto.mockReturnValue(mappedPost);

      const result = await service.listMyOffers(providerViewer, {
        status: 'pending',
        page: 1,
        limit: 20,
      });

      expect(mockOffersQb.andWhere).toHaveBeenCalledWith(
        'offer.status = :status',
        { status: 'pending' },
      );
      expect(mockPostsService.toPostResponseDto).toHaveBeenCalledWith(
        offer.post,
        providerViewer,
        3,
      );
      expect(result.data[0].post).toEqual(mappedPost);
    });
  });

  describe('declineOffer', () => {
    it('transitions a pending offer to rejected while keeping post open', async () => {
      const pendingOffer = makeOffer();
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(pendingOffer);
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockProvidersService.findByUserId.mockResolvedValue(makeProfile());

      const result = await service.declineOffer(postId, offerId, clientViewer);

      expect(result.status).toBe('rejected');
      expect(mockOffersRepo.update).toHaveBeenCalledWith(
        { id: offerId, postId, status: 'pending' },
        { status: 'rejected' },
      );
    });

    it('throws 409 when offer is not pending', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(
        makeOffer({ status: 'accepted' }),
      );

      await expect(
        service.declineOffer(postId, offerId, clientViewer),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('acceptOffer', () => {
    it('calls payments hold, assigns post, rejects siblings, and queues offer.accepted', async () => {
      const openPost = makePost();
      const assignedPost = makePost({
        status: 'assigned',
        assignedProviderId: providerViewer.sub,
      });
      const mappedPost = { id: postId, status: 'assigned' };

      mockPostsService.findById.mockResolvedValue(openPost);
      mockOffersRepo.findOne.mockResolvedValue(makeOffer());
      mockProvidersService.isVerified.mockResolvedValue(true);
      fetchMock.mockResolvedValue({
        ok: true,
        status: 201,
        json: async () => ({ id: holdId, totalAmount: 65 }),
      });
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockOffersQb.execute.mockResolvedValue({ affected: 1 });
      mockPostsService.markAssigned.mockResolvedValue(assignedPost);
      mockPostsService.toPostResponseDto.mockReturnValue(mappedPost);

      const result = await service.acceptOffer(
        postId,
        offerId,
        clientViewer,
        'corr-123',
      );

      expect(fetchMock).toHaveBeenCalledWith(
        'http://payments:3002/internal/payments/hold',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'x-internal-api-key': 'test-internal-api-key-value',
            'Idempotency-Key': `hold-${offerId}`,
            'X-Correlation-Id': 'corr-123',
          }),
        }),
      );
      expect(mockPostsService.markAssigned).toHaveBeenCalledWith(
        mockManager,
        postId,
        providerViewer.sub,
      );
      expect(mockChatService.openForOffer).toHaveBeenCalledWith(mockManager, {
        offerId,
        postId,
        clientId: clientViewer.sub,
        providerId: providerViewer.sub,
      });
      expect(mockChatService.notifyConversationOpened).toHaveBeenCalledOnce();
      expect(mockSettlementsQueue.add).not.toHaveBeenCalled();
      expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
        'offer.accepted',
        expect.objectContaining({
          type: 'offer.accepted',
          recipientUserId: providerViewer.sub,
          postId,
          amount: 65,
        }),
        expect.objectContaining({ jobId: expect.stringMatching(/^notify-/) }),
      );
      expect(result).toEqual({
        post: mappedPost,
        acceptedOfferId: offerId,
        paymentHoldId: holdId,
        heldAmount: 65,
      });
    });

    it('rejects suspended provider before calling payments service', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(
        makeOffer({ provider: makeUser({ isSuspended: true }) }),
      );
      mockProvidersService.isVerified.mockResolvedValue(true);

      await expect(
        service.acceptOffer(postId, offerId, clientViewer),
      ).rejects.toThrow(ConflictException);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('retries once on transient 5xx and succeeds on retry', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(makeOffer());
      mockProvidersService.isVerified.mockResolvedValue(true);
      fetchMock
        .mockResolvedValueOnce({ ok: false, status: 503 })
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: async () => ({ id: holdId, totalAmount: 65 }),
        });
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockOffersQb.execute.mockResolvedValue({ affected: 0 });
      mockPostsService.markAssigned.mockResolvedValue(
        makePost({ status: 'assigned' }),
      );
      mockPostsService.toPostResponseDto.mockReturnValue({ id: postId });

      const result = await service.acceptOffer(postId, offerId, clientViewer);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.paymentHoldId).toBe(holdId);
    });

    it('throws 504 GatewayTimeoutException when hold times out across retries', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(makeOffer());
      mockProvidersService.isVerified.mockResolvedValue(true);
      const timeoutErr = new Error('The operation timed out');
      timeoutErr.name = 'TimeoutError';
      fetchMock.mockRejectedValue(timeoutErr);

      await expect(
        service.acceptOffer(postId, offerId, clientViewer),
      ).rejects.toThrow(GatewayTimeoutException);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('throws 502 BadGatewayException when payments returns 5xx across retries', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(makeOffer());
      mockProvidersService.isVerified.mockResolvedValue(true);
      fetchMock.mockResolvedValue({ ok: false, status: 502 });

      await expect(
        service.acceptOffer(postId, offerId, clientViewer),
      ).rejects.toThrow(BadGatewayException);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not retry on 4xx responses from payments service', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne.mockResolvedValue(makeOffer());
      mockProvidersService.isVerified.mockResolvedValue(true);
      fetchMock.mockResolvedValue({ ok: false, status: 409 });

      await expect(
        service.acceptOffer(postId, offerId, clientViewer),
      ).rejects.toThrow(ConflictException);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('enqueues Saga refund_full compensation when local tx fails after hold succeeds', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne
        .mockResolvedValueOnce(makeOffer())
        .mockResolvedValueOnce(null);
      mockProvidersService.isVerified.mockResolvedValue(true);
      fetchMock.mockResolvedValue({
        ok: true,
        status: 201,
        json: async () => ({ id: holdId, totalAmount: 65 }),
      });
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockOffersQb.execute.mockResolvedValue({ affected: 0 });
      mockPostsService.markAssigned.mockRejectedValueOnce(
        new Error('DB write failure'),
      );

      await expect(
        service.acceptOffer(postId, offerId, clientViewer),
      ).rejects.toThrow('DB write failure');

      expect(mockSettlementsQueue.add).toHaveBeenCalledWith(
        'refund_full',
        { offerId, postId, action: 'refund_full' },
        { jobId: `settle-${offerId}` },
      );
    });

    it('skips Saga refund_full if concurrent winner already accepted this same offer', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersRepo.findOne
        .mockResolvedValueOnce(makeOffer())
        .mockResolvedValueOnce(makeOffer({ status: 'accepted' }));
      mockProvidersService.isVerified.mockResolvedValue(true);
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ id: holdId, totalAmount: 65 }),
      });
      mockPostsService.markAssigned.mockResolvedValueOnce(
        makePost({ status: 'assigned' }),
      );
      mockOffersRepo.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.acceptOffer(postId, offerId, clientViewer),
      ).rejects.toThrow(ConflictException);
      expect(mockSettlementsQueue.add).not.toHaveBeenCalled();
    });

    it('synthesizes a demo hold and skips payments fetch and Saga refund when skipPaymentHold is enabled outside production', async () => {
      const demoModule = await Test.createTestingModule({
        providers: [
          OffersService,
          { provide: getRepositoryToken(Offer), useValue: mockOffersRepo },
          {
            provide: getRepositoryToken(PostCancellation),
            useValue: mockCancellationsRepo,
          },
          { provide: DataSource, useValue: mockDataSource },
          { provide: PostsService, useValue: mockPostsService },
          { provide: UsersService, useValue: mockUsersService },
          { provide: ProvidersService, useValue: mockProvidersService },
          { provide: ChatService, useValue: mockChatService },
          {
            provide: getQueueToken(PAYMENT_SETTLEMENTS_QUEUE),
            useValue: mockSettlementsQueue,
          },
          {
            provide: getQueueToken(NOTIFICATIONS_QUEUE),
            useValue: mockNotificationsQueue,
          },
          {
            provide: offersPaymentsConfig.KEY,
            useValue: {
              isProduction: false,
              paymentsServiceUrl: 'http://localhost:3002',
              internalApiKey: 'test-internal-api-key-value',
              skipPaymentHold: true,
            },
          },
        ],
      }).compile();

      try {
        const demoService = demoModule.get(OffersService);
        const openPost = makePost();
        const assignedPost = makePost({
          status: 'assigned',
          assignedProviderId: providerViewer.sub,
        });
        const mappedPost = { id: postId, status: 'assigned' };

        mockPostsService.findById.mockResolvedValue(openPost);
        mockOffersRepo.findOne.mockResolvedValue(makeOffer());
        mockProvidersService.isVerified.mockResolvedValue(true);
        mockOffersRepo.update.mockResolvedValue({ affected: 1 });
        mockOffersQb.execute.mockResolvedValue({ affected: 0 });
        mockPostsService.markAssigned.mockResolvedValue(assignedPost);
        mockPostsService.toPostResponseDto.mockReturnValue(mappedPost);

        const result = await demoService.acceptOffer(
          postId,
          offerId,
          clientViewer,
        );

        expect(fetchMock).not.toHaveBeenCalled();
        expect(mockPostsService.markAssigned).toHaveBeenCalledWith(
          mockManager,
          postId,
          providerViewer.sub,
        );
        expect(result).toEqual({
          post: mappedPost,
          acceptedOfferId: offerId,
          paymentHoldId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
          heldAmount: 65,
        });

        mockPostsService.markAssigned.mockRejectedValueOnce(
          new Error('DB failure in demo mode'),
        );
        await expect(
          demoService.acceptOffer(postId, offerId, clientViewer),
        ).rejects.toThrow('DB failure in demo mode');
        expect(mockSettlementsQueue.add).not.toHaveBeenCalled();
      } finally {
        await demoModule.close();
      }
    });

    it('still calls payments fetch when isProduction is true even if skipPaymentHold is set', async () => {
      const prodModule = await Test.createTestingModule({
        providers: [
          OffersService,
          { provide: getRepositoryToken(Offer), useValue: mockOffersRepo },
          {
            provide: getRepositoryToken(PostCancellation),
            useValue: mockCancellationsRepo,
          },
          { provide: DataSource, useValue: mockDataSource },
          { provide: PostsService, useValue: mockPostsService },
          { provide: UsersService, useValue: mockUsersService },
          { provide: ProvidersService, useValue: mockProvidersService },
          { provide: ChatService, useValue: mockChatService },
          {
            provide: getQueueToken(PAYMENT_SETTLEMENTS_QUEUE),
            useValue: mockSettlementsQueue,
          },
          {
            provide: getQueueToken(NOTIFICATIONS_QUEUE),
            useValue: mockNotificationsQueue,
          },
          {
            provide: offersPaymentsConfig.KEY,
            useValue: {
              isProduction: true,
              paymentsServiceUrl: 'http://payments:3002',
              internalApiKey: 'test-internal-api-key-value',
              skipPaymentHold: true,
            },
          },
        ],
      }).compile();

      try {
        const prodService = prodModule.get(OffersService);
        mockPostsService.findById.mockResolvedValue(makePost());
        mockOffersRepo.findOne.mockResolvedValue(makeOffer());
        mockProvidersService.isVerified.mockResolvedValue(true);
        fetchMock.mockResolvedValue({ ok: false, status: 502 });

        await expect(
          prodService.acceptOffer(postId, offerId, clientViewer),
        ).rejects.toThrow(BadGatewayException);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        await prodModule.close();
      }
    });
  });

  describe('cancelAndReopenPost', () => {
    it('queues refund_full when cancelling while assigned', async () => {
      const assignedPost = makePost({
        status: 'assigned',
        assignedProviderId: providerViewer.sub,
      });
      const reopenedPost = makePost({ status: 'open' });
      const acceptedOffer = makeOffer({ status: 'accepted' });

      mockPostsService.findById.mockResolvedValue(assignedPost);
      mockOffersRepo.findOne.mockResolvedValue(acceptedOffer);
      mockCancellationsRepo.save.mockResolvedValue(makeCancellation());
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockPostsService.reopen.mockResolvedValue(reopenedPost);
      mockPostsService.toPostResponseDto.mockReturnValue({
        id: postId,
        status: 'open',
      });

      const result = await service.cancelAndReopenPost(postId, clientViewer, {
        reason: 'Plans changed before departure',
      });

      expect(mockCancellationsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          postId,
          offerId,
          postStatusAtCancel: 'assigned',
          reason: 'Plans changed before departure',
          adminStatus: 'unread',
        }),
      );
      expect(mockSettlementsQueue.add).toHaveBeenCalledWith(
        'refund_full',
        { offerId, postId, action: 'refund_full' },
        { jobId: `settle-${offerId}` },
      );
      expect(mockChatService.closeForOffer).toHaveBeenCalledWith(
        mockManager,
        offerId,
        'cancelled',
      );
      expect(mockChatService.notifyConversationClosed).toHaveBeenCalledOnce();
      expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
        'post.cancelled',
        expect.objectContaining({
          type: 'post.cancelled',
          recipientUserId: providerViewer.sub,
          postId,
        }),
        expect.objectContaining({ jobId: expect.stringMatching(/^notify-/) }),
      );
      expect(result).toEqual({
        post: { id: postId, status: 'open' },
        postStatusAtCancel: 'assigned',
        settlementQueued: 'refund_full',
      });
    });

    it('queues split_50_50 when cancelling while on_the_way', async () => {
      const onTheWayPost = makePost({
        status: 'on_the_way',
        assignedProviderId: providerViewer.sub,
      });
      const reopenedPost = makePost({ status: 'open' });
      const acceptedOffer = makeOffer({ status: 'accepted' });

      mockPostsService.findById.mockResolvedValue(onTheWayPost);
      mockOffersRepo.findOne.mockResolvedValue(acceptedOffer);
      mockCancellationsRepo.save.mockResolvedValue(makeCancellation());
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockPostsService.reopen.mockResolvedValue(reopenedPost);
      mockPostsService.toPostResponseDto.mockReturnValue({
        id: postId,
        status: 'open',
      });

      const result = await service.cancelAndReopenPost(postId, clientViewer, {
        reason: 'Provider delayed after departing',
      });

      expect(mockSettlementsQueue.add).toHaveBeenCalledWith(
        'split_50_50',
        { offerId, postId, action: 'split_50_50' },
        { jobId: `settle-${offerId}` },
      );
      expect(result.postStatusAtCancel).toBe('on_the_way');
      expect(result.settlementQueued).toBe('split_50_50');
    });

    it('throws 409 Conflict when post is in_progress', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({ status: 'in_progress' }),
      );

      await expect(
        service.cancelAndReopenPost(postId, clientViewer, {
          reason: 'Trying to cancel mid job',
        }),
      ).rejects.toThrow(ConflictException);
      expect(mockSettlementsQueue.add).not.toHaveBeenCalled();
    });

    it('allows cancelling an expired ASAP post without newExpiresAt (closes as cancelled)', async () => {
      const expiredAsapPost = makePost({
        status: 'assigned',
        assignedProviderId: providerViewer.sub,
        expiresAt: new Date(Date.now() - 60_000),
      });
      const cancelledPost = makePost({ status: 'cancelled' });
      const acceptedOffer = makeOffer({ status: 'accepted' });

      mockPostsService.findById.mockResolvedValue(expiredAsapPost);
      mockOffersRepo.findOne.mockResolvedValue(acceptedOffer);
      mockCancellationsRepo.save.mockResolvedValue(makeCancellation());
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockPostsService.reopen.mockResolvedValue(cancelledPost);
      mockPostsService.toPostResponseDto.mockReturnValue({
        id: postId,
        status: 'cancelled',
      });

      const result = await service.cancelAndReopenPost(postId, clientViewer, {
        reason: 'Deadline passed and provider did not show',
      });

      expect(mockPostsService.reopen).toHaveBeenCalledWith(
        mockManager,
        postId,
        undefined,
      );
      expect(mockSettlementsQueue.add).toHaveBeenCalledWith(
        'refund_full',
        { offerId, postId, action: 'refund_full' },
        { jobId: `settle-${offerId}` },
      );
      expect(mockChatService.closeForOffer).toHaveBeenCalledWith(
        mockManager,
        offerId,
        'cancelled',
      );
      expect(mockChatService.notifyConversationClosed).toHaveBeenCalledOnce();
      expect(result).toEqual({
        post: { id: postId, status: 'cancelled' },
        postStatusAtCancel: 'assigned',
        settlementQueued: 'refund_full',
      });
    });

    it('reopens an expired ASAP post when a future newExpiresAt is provided', async () => {
      const expiredAsapPost = makePost({
        status: 'assigned',
        assignedProviderId: providerViewer.sub,
        expiresAt: new Date(Date.now() - 60_000),
      });
      const futureExpiry = new Date(Date.now() + 3_600_000);
      const reopenedPost = makePost({
        status: 'open',
        expiresAt: futureExpiry,
      });
      const acceptedOffer = makeOffer({ status: 'accepted' });

      mockPostsService.findById.mockResolvedValue(expiredAsapPost);
      mockOffersRepo.findOne.mockResolvedValue(acceptedOffer);
      mockCancellationsRepo.save.mockResolvedValue(makeCancellation());
      mockOffersRepo.update.mockResolvedValue({ affected: 1 });
      mockPostsService.reopen.mockResolvedValue(reopenedPost);
      mockPostsService.toPostResponseDto.mockReturnValue({
        id: postId,
        status: 'open',
      });

      const result = await service.cancelAndReopenPost(postId, clientViewer, {
        reason: 'Reopening expired ASAP post with new deadline',
        newExpiresAt: futureExpiry.toISOString(),
      });

      expect(mockPostsService.reopen).toHaveBeenCalledWith(
        mockManager,
        postId,
        futureExpiry,
      );
      expect(result.post.status).toBe('open');
    });

    it('rejects newExpiresAt on scheduled posts with 400 BadRequestException', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({
          status: 'assigned',
          timingType: 'scheduled',
          expiresAt: null,
        }),
      );

      await expect(
        service.cancelAndReopenPost(postId, clientViewer, {
          reason: 'Trying newExpiresAt on scheduled post',
          newExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockSettlementsQueue.add).not.toHaveBeenCalled();
    });
  });

  describe('BE-1 and Reviews exported helpers', () => {
    it('findAcceptedOfferByPostId uses provided manager when present', async () => {
      const accepted = makeOffer({ status: 'accepted' });
      mockOffersRepo.findOne.mockResolvedValue(accepted);

      const result = await service.findAcceptedOfferByPostId(
        postId,
        mockManager as never,
      );

      expect(mockManager.getRepository).toHaveBeenCalledWith(Offer);
      expect(mockOffersRepo.findOne).toHaveBeenCalledWith({
        where: { postId, status: 'accepted' },
        relations: { provider: true },
      });
      expect(result).toBe(accepted);
    });

    it('lists, updates, and counts cancellation moderation items', async () => {
      const row = makeCancellation();
      mockCancellationsQb.getManyAndCount.mockResolvedValue([[row], 1]);
      mockCancellationsRepo.findOne.mockResolvedValue(row);
      mockCancellationsRepo.save.mockResolvedValue({
        ...row,
        adminStatus: 'reviewed',
        adminActionLog: 'Warned provider',
      });
      mockCancellationsRepo.count.mockResolvedValue(4);

      const list = await service.listCancellationsForAdmin({
        adminStatus: 'unread',
        page: 1,
        limit: 20,
      });
      expect(list.total).toBe(1);
      expect(list.items[0]).toEqual({
        id: row.id,
        type: 'cancellation',
        postId,
        clientId: clientViewer.sub,
        clientName: 'Ali Client',
        providerId: providerViewer.sub,
        providerName: 'Sara Provider',
        providerSuspended: false,
        postStatusAtCancel: 'on_the_way',
        rating: null,
        text: 'Provider delayed by 30 minutes',
        adminStatus: 'unread',
        adminActionLog: null,
        createdAt: '2026-11-29T11:00:00.000Z',
      });

      const updated = await service.updateCancellationModeration(
        row.id,
        'reviewed',
        'Warned provider',
      );
      expect(updated.adminStatus).toBe('reviewed');
      expect(updated.adminActionLog).toBe('Warned provider');

      await expect(service.countUnreadCancellations()).resolves.toBe(4);
    });
  });
});
