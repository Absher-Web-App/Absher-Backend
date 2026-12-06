import { getQueueToken } from '@nestjs/bullmq';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import {
  NOTIFICATIONS_QUEUE,
  PAYMENT_SETTLEMENTS_QUEUE,
} from '@absher/contracts';
import type { Offer } from '../offers/entities/offer.entity.js';
import { ChatService } from '../chat/chat.service.js';
import { OffersService } from '../offers/offers.service.js';
import type { JobPost } from '../posts/entities/job-post.entity.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import type { User } from '../users/entities/user.entity.js';
import { AdminNote } from './entities/admin-note.entity.js';
import { Review } from './entities/review.entity.js';
import { ReviewsService } from './reviews.service.js';

describe('ReviewsService', () => {
  let service: ReviewsService;

  const clientViewer: JwtPayload = {
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'client@example.test',
    role: 'client',
  };

  const providerId = '33333333-3333-4333-8333-333333333333';
  const postId = '22222222-2222-4222-8222-222222222222';
  const offerId = '44444444-4444-4444-8444-444444444444';

  const makePost = (overrides: Partial<JobPost> = {}): JobPost =>
    ({
      id: postId,
      clientId: clientViewer.sub,
      categoryId: '66666666-6666-4666-8666-666666666666',
      category: { nameEn: 'Car Wash' },
      assignedProviderId: providerId,
      status: 'in_progress',
      completedAt: new Date('2026-11-29T12:00:00.000Z'),
      ...overrides,
    }) as JobPost;

  const makeOffer = (): Offer =>
    ({
      id: offerId,
      postId,
      providerId,
      offeredPrice: '65.00',
      status: 'accepted',
      provider: {
        id: providerId,
        fullName: 'Sara Provider',
        email: 'provider@example.test',
        isSuspended: false,
      } as User,
    }) as Offer;

  const makeAdminNote = (overrides: Partial<AdminNote> = {}): AdminNote =>
    ({
      id: '99999999-9999-4999-8999-999999999999',
      postId,
      clientId: clientViewer.sub,
      providerId,
      client: { id: clientViewer.sub, fullName: 'Ali Client' } as User,
      provider: {
        id: providerId,
        fullName: 'Sara Provider',
        isSuspended: false,
      } as User,
      noteText: 'Arrived on time and courteous',
      adminStatus: 'unread',
      adminActionLog: null,
      createdAt: new Date('2026-11-29T12:05:00.000Z'),
      ...overrides,
    }) as AdminNote;

  const mockReviewsQb = {
    select: vi.fn().mockReturnThis(),
    addSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    getRawOne: vi.fn(),
  };

  const mockAdminNotesQb = {
    innerJoinAndSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    addOrderBy: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    getManyAndCount: vi.fn(),
  };

  const mockReviewsRepo = {
    create: vi.fn((data: Partial<Review>) => data),
    save: vi.fn(),
    find: vi.fn(),
    findOne: vi.fn(),
    createQueryBuilder: vi.fn(() => mockReviewsQb),
  };

  const mockAdminNotesRepo = {
    create: vi.fn((data: Partial<AdminNote>) => data),
    save: vi.fn(),
    findOne: vi.fn(),
    count: vi.fn(),
    createQueryBuilder: vi.fn(() => mockAdminNotesQb),
  };

  const mockManager = {
    getRepository: vi.fn((entity: unknown) =>
      entity === AdminNote ? mockAdminNotesRepo : mockReviewsRepo,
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
    complete: vi.fn(),
  };

  const mockProvidersService = {
    updateStats: vi.fn(),
  };

  const mockOffersService = {
    findAcceptedOfferByPostId: vi.fn(),
  };

  const mockSettlementsQueue = {
    add: vi.fn(),
  };

  const mockNotificationsQueue = {
    add: vi.fn(),
  };

  const mockChatService = {
    closeForOffer: vi.fn().mockResolvedValue({
      id: '77777777-7777-4777-8777-777777777777',
      offerId,
      postId,
      clientId: clientViewer.sub,
      providerId,
      status: 'closed',
      closedReason: 'completed',
      closedAt: new Date('2026-11-29T12:00:00.000Z'),
    }),
    notifyConversationClosed: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockReviewsRepo.createQueryBuilder.mockReturnValue(mockReviewsQb);
    mockAdminNotesRepo.createQueryBuilder.mockReturnValue(mockAdminNotesQb);
    mockManager.getRepository.mockImplementation((entity: unknown) =>
      entity === AdminNote ? mockAdminNotesRepo : mockReviewsRepo,
    );

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        ReviewsService,
        { provide: getRepositoryToken(Review), useValue: mockReviewsRepo },
        {
          provide: getRepositoryToken(AdminNote),
          useValue: mockAdminNotesRepo,
        },
        { provide: DataSource, useValue: mockDataSource },
        { provide: PostsService, useValue: mockPostsService },
        { provide: ProvidersService, useValue: mockProvidersService },
        { provide: OffersService, useValue: mockOffersService },
        { provide: ChatService, useValue: mockChatService },
        {
          provide: getQueueToken(PAYMENT_SETTLEMENTS_QUEUE),
          useValue: mockSettlementsQueue,
        },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: mockNotificationsQueue,
        },
      ],
    }).compile();

    service = moduleRef.get(ReviewsService);
  });

  describe('completePost', () => {
    it('completes post, updates provider stats, saves privateNote to AdminNote, and queues release + notification', async () => {
      mockPostsService.findById.mockResolvedValue(makePost());
      mockOffersService.findAcceptedOfferByPostId.mockResolvedValue(
        makeOffer(),
      );
      mockPostsService.complete.mockResolvedValue(
        makePost({ status: 'completed' }),
      );
      mockReviewsRepo.save.mockResolvedValue({ id: 'rev-1' });
      mockReviewsQb.getRawOne.mockResolvedValue({
        avgRating: '4.6667',
        completedJobsCount: 3,
      });
      mockAdminNotesRepo.save.mockResolvedValue(makeAdminNote());
      mockNotificationsQueue.add.mockRejectedValue(new Error('Redis hiccup'));

      const result = await service.completePost(postId, clientViewer, {
        rating: 5,
        privateNote: '  Great work  ',
      });

      expect(mockPostsService.complete).toHaveBeenCalledWith(
        mockManager,
        postId,
      );
      expect(mockProvidersService.updateStats).toHaveBeenCalledWith(
        mockManager,
        providerId,
        4.67,
        3,
      );
      expect(mockAdminNotesRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          postId,
          noteText: 'Great work',
          adminStatus: 'unread',
        }),
      );
      expect(mockSettlementsQueue.add).toHaveBeenCalledWith(
        'release',
        { offerId, postId, action: 'release' },
        { jobId: `settle-${offerId}` },
      );
      expect(mockChatService.closeForOffer).toHaveBeenCalledWith(
        mockManager,
        offerId,
        'completed',
      );
      expect(mockChatService.notifyConversationClosed).toHaveBeenCalledOnce();
      expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
        'job.completed',
        expect.objectContaining({
          type: 'job.completed',
          recipientUserId: providerId,
          postId,
        }),
        expect.objectContaining({ jobId: expect.stringMatching(/^notify-/) }),
      );
      expect(result).toEqual({
        postId,
        status: 'completed',
        rating: 5,
        paymentReleaseQueued: true,
        completedAt: '2026-11-29T12:00:00.000Z',
      });
    });

    it('skips AdminNote insert when privateNote is absent or blank', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({ status: 'in_progress' }),
      );
      mockOffersService.findAcceptedOfferByPostId.mockResolvedValue(
        makeOffer(),
      );
      mockPostsService.complete.mockResolvedValue(
        makePost({ status: 'completed' }),
      );
      mockReviewsQb.getRawOne.mockResolvedValue({
        avgRating: '5.00',
        completedJobsCount: 1,
      });

      await service.completePost(postId, clientViewer, {
        rating: 5,
        privateNote: '   ',
      });

      expect(mockAdminNotesRepo.save).not.toHaveBeenCalled();
    });

    it('throws 404 when caller does not own post', async () => {
      mockPostsService.findById.mockResolvedValue(
        makePost({ clientId: '99999999-9999-4999-8999-999999999999' }),
      );

      await expect(
        service.completePost(postId, clientViewer, { rating: 5 }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws 409 when post is still open, assigned, on_the_way, or already completed', async () => {
      for (const status of [
        'open',
        'assigned',
        'on_the_way',
        'completed',
      ] as const) {
        mockPostsService.findById.mockResolvedValueOnce(makePost({ status }));

        await expect(
          service.completePost(postId, clientViewer, { rating: 5 }),
        ).rejects.toThrow(ConflictException);
      }
      expect(mockPostsService.complete).not.toHaveBeenCalled();
    });
  });

  describe('BE-1 moderation helpers', () => {
    it('lists, updates, and counts admin note moderation items', async () => {
      const note = makeAdminNote();
      mockAdminNotesQb.getManyAndCount.mockResolvedValue([[note], 1]);
      mockReviewsRepo.find.mockResolvedValue([{ postId, rating: 4 }]);
      mockAdminNotesRepo.findOne.mockResolvedValue(note);
      mockAdminNotesRepo.save.mockResolvedValue({
        ...note,
        adminStatus: 'action_taken',
        adminActionLog: 'Reviewed note',
      });
      mockReviewsRepo.findOne.mockResolvedValue({ postId, rating: 4 });
      mockAdminNotesRepo.count.mockResolvedValue(2);

      const list = await service.listAdminNotesForAdmin({
        adminStatus: 'unread',
        page: 1,
        limit: 20,
      });
      expect(list.total).toBe(1);
      expect(list.items[0]).toEqual({
        id: note.id,
        type: 'admin_note',
        postId,
        clientId: clientViewer.sub,
        clientName: 'Ali Client',
        providerId,
        providerName: 'Sara Provider',
        providerSuspended: false,
        postStatusAtCancel: null,
        rating: 4,
        text: 'Arrived on time and courteous',
        adminStatus: 'unread',
        adminActionLog: null,
        createdAt: '2026-11-29T12:05:00.000Z',
      });

      const updated = await service.updateAdminNoteModeration(
        note.id,
        'action_taken',
        'Reviewed note',
      );
      expect(updated.adminStatus).toBe('action_taken');
      expect(updated.adminActionLog).toBe('Reviewed note');

      await expect(service.countUnreadAdminNotes()).resolves.toBe(2);
    });
  });
});
