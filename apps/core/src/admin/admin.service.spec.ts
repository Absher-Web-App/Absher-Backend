import { Test } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CategoriesService } from '../categories/categories.service.js';
import { ChatService } from '../chat/chat.service.js';
import { uploadConfig } from '../config/upload.config.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { UsersService } from '../users/users.service.js';
import { AdminService } from './admin.service.js';

describe('AdminService H1 (mocked owner services)', () => {
  const categories = { findAllForAdmin: vi.fn() };
  const users = {
    getUserOverviewCounts: vi.fn(),
    listUsersForAdmin: vi.fn(),
    setSuspension: vi.fn(),
  };
  const posts = { getPostOverviewCounts: vi.fn(), listPostsForAdmin: vi.fn() };
  const providers = {
    countPendingVerifications: vi.fn(),
    listVerifications: vi.fn(),
    getVerificationDocumentKey: vi.fn(),
    findByUserId: vi.fn(),
    setVerificationResult: vi.fn(),
  };
  const offers = { countUnreadCancellations: vi.fn() };
  const reviews = { countUnreadAdminNotes: vi.fn() };
  const chat = {
    disconnectUser: vi.fn(),
    listConversationsForAdmin: vi.fn(),
    listMessages: vi.fn(),
  };
  let service: AdminService;

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: CategoriesService, useValue: categories },
        { provide: UsersService, useValue: users },
        { provide: PostsService, useValue: posts },
        { provide: ProvidersService, useValue: providers },
        { provide: OffersService, useValue: offers },
        { provide: ReviewsService, useValue: reviews },
        { provide: ChatService, useValue: chat },
        { provide: uploadConfig.KEY, useValue: { verificationDir: 'unused' } },
      ],
    }).compile();
    service = moduleRef.get(AdminService);
  });

  it('delegates all-category listing to CategoriesService', async () => {
    categories.findAllForAdmin.mockResolvedValue([
      { id: 'inactive', isActive: false },
    ]);
    expect(await service.listCategories()).toEqual({
      data: [{ id: 'inactive', isActive: false }],
    });
    expect(categories.findAllForAdmin).toHaveBeenCalledOnce();
  });

  it('aggregates all five owner-service counts', async () => {
    users.getUserOverviewCounts.mockResolvedValue({
      totalUsers: 10,
      clientsCount: 6,
      providersCount: 4,
      suspendedProvidersCount: 1,
    });
    posts.getPostOverviewCounts.mockResolvedValue({
      openPostsCount: 2,
      activePostsCount: 3,
      completedPostsCount: 4,
      cancelledPostsCount: 1,
    });
    providers.countPendingVerifications.mockResolvedValue(5);
    offers.countUnreadCancellations.mockResolvedValue(2);
    reviews.countUnreadAdminNotes.mockResolvedValue(3);
    expect(await service.getOverview()).toEqual({
      totalUsers: 10,
      clientsCount: 6,
      providersCount: 4,
      suspendedProvidersCount: 1,
      openPostsCount: 2,
      activePostsCount: 3,
      completedPostsCount: 4,
      cancelledPostsCount: 1,
      unreadModerationCount: 5,
      pendingVerificationsCount: 5,
    });
  });

  it('passes user filters and strips unexpected secret fields', async () => {
    users.listUsersForAdmin.mockResolvedValue({
      data: [
        {
          id: 'user-id',
          fullName: 'Client',
          email: 'client@example.test',
          phone: '1',
          role: 'client',
          city: 'City',
          avatarUrl: null,
          isSuspended: false,
          verificationStatus: null,
          avgRating: null,
          completedJobsCount: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          passwordHash: 'never-return',
        },
      ],
      total: 1,
      page: 2,
      limit: 5,
    });
    const result = await service.listUsers({
      role: 'client',
      isSuspended: false,
      search: 'Client',
      page: 2,
      limit: 5,
    });
    expect(users.listUsersForAdmin).toHaveBeenCalledWith({
      role: 'client',
      isSuspended: false,
      search: 'Client',
      page: 2,
      limit: 5,
    });
    expect(result).toMatchObject({ total: 1, page: 2, limit: 5 });
    expect(result.data[0]).not.toHaveProperty('passwordHash');
  });

  it('passes post filters through the frozen service interface', async () => {
    posts.listPostsForAdmin.mockResolvedValue({
      data: [],
      total: 0,
      page: 3,
      limit: 10,
    });
    expect(
      await service.listPosts({
        status: 'open',
        city: 'Damascus',
        page: 3,
        limit: 10,
      }),
    ).toEqual({
      data: [],
      total: 0,
      page: 3,
      limit: 10,
    });
    expect(posts.listPostsForAdmin).toHaveBeenCalledWith({
      status: 'open',
      city: 'Damascus',
      categoryId: undefined,
      page: 3,
      limit: 10,
    });
  });

  it('rejects self-suspension before calling UsersService', async () => {
    await expect(
      service.setUserSuspension('same-id', 'same-id', { isSuspended: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(users.setSuspension).not.toHaveBeenCalled();
  });

  it('updates through UsersService and returns public fields only', async () => {
    users.setSuspension.mockResolvedValue({
      id: 'target-id',
      fullName: 'Client',
      email: 'client@example.test',
      phone: '1',
      role: 'client',
      city: 'City',
      avatarUrl: null,
      isSuspended: true,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      passwordHash: 'never-return',
      refreshTokenHash: null,
    });
    const result = await service.setUserSuspension('target-id', 'admin-id', {
      isSuspended: true,
      reason: 'Policy violation',
    });
    expect(users.setSuspension).toHaveBeenCalledWith('target-id', true);
    expect(chat.disconnectUser).toHaveBeenCalledWith('target-id');
    expect(result).toMatchObject({ id: 'target-id', isSuspended: true });
    expect(result).not.toHaveProperty('passwordHash');
    expect(result).not.toHaveProperty('refreshTokenHash');
  });

  it('propagates a missing target without logging a successful suspension', async () => {
    users.setSuspension.mockRejectedValue(
      new NotFoundException('User not found'),
    );
    await expect(
      service.setUserSuspension('missing', 'admin-id', { isSuspended: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
