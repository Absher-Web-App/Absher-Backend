import { getQueueToken } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import type { JobPost } from '../posts/entities/job-post.entity.js';
import { PostsService } from '../posts/posts.service.js';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { ProvidersService } from '../providers/providers.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';
import { OffersService } from './offers.service.js';

describe('OffersService (Step A)', () => {
  let service: OffersService;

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

  const makeUser = (overrides: Partial<User> = {}): User =>
    ({
      id: providerViewer.sub,
      fullName: 'Sara Provider',
      email: 'provider@example.test',
      phone: '+966500000002',
      passwordHash: 'hash',
      refreshTokenHash: null,
      refreshTokenExpiresAt: null,
      role: 'provider',
      city: 'Riyadh',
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
      phone: '+966500000001',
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
      city: 'Riyadh',
      area: 'Al Olaya',
      exactAddress: 'Tower B',
      latitude: '24.713552',
      longitude: '46.675296',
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
    getManyAndCount: vi.fn(),
    getRawMany: vi.fn(),
  };

  const mockOffersRepo = {
    create: vi.fn((data: Partial<Offer>) => data),
    save: vi.fn(),
    update: vi.fn(),
    findOne: vi.fn(),
    createQueryBuilder: vi.fn(() => mockOffersQb),
  };

  const mockCancellationsRepo = {
    findOne: vi.fn(),
  };

  const mockManager = {
    getRepository: vi.fn(() => mockOffersRepo),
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

  const mockNotificationsQueue = {
    add: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockOffersRepo.createQueryBuilder.mockReturnValue(mockOffersQb);
    mockManager.getRepository.mockReturnValue(mockOffersRepo);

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
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: mockNotificationsQueue,
        },
      ],
    }).compile();

    service = moduleRef.get(OffersService);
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
          city: 'Riyadh',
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
});
