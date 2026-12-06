import { randomUUID } from 'node:crypto';
import { mkdtemp, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotFoundException, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import type { Repository } from 'typeorm';
import { configureApp } from '@absher/common';
import type { ModerationItemResponse } from '@absher/contracts';
import { AppModule } from '../app.module.js';
import { CategoriesService } from '../categories/categories.service.js';
import { ServiceCategory } from '../categories/entities/service-category.entity.js';
import { ChatService } from '../chat/chat.service.js';
import { uploadConfig } from '../config/upload.config.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { UsersService } from '../users/users.service.js';

function moderationItem(
  id: string,
  type: 'admin_note' | 'cancellation',
  createdAt: string,
): ModerationItemResponse {
  return {
    id,
    type,
    postId: '33333333-3333-4333-8333-333333333333',
    clientId: '44444444-4444-4444-8444-444444444444',
    clientName: 'Client',
    providerId: '55555555-5555-4555-8555-555555555555',
    providerName: 'Provider',
    providerSuspended: false,
    postStatusAtCancel: type === 'cancellation' ? 'assigned' : null,
    rating: type === 'admin_note' ? 4 : null,
    text: 'Private moderation text',
    adminStatus: 'unread',
    adminActionLog: null,
    createdAt,
  };
}

describe('Admin H1 HTTP (real CategoriesService/core_test; mocked teammate services)', () => {
  const users = {
    getUserOverviewCounts: vi.fn(),
    listUsersForAdmin: vi.fn(),
    setSuspension: vi.fn(),
  };
  const posts = { getPostOverviewCounts: vi.fn(), listPostsForAdmin: vi.fn() };
  const providers = {
    countPendingVerifications: vi.fn(),
    listVerifications: vi.fn(),
    getVerificationDocumentInfo: vi.fn(),
    setVerificationResult: vi.fn(),
  };
  const offers = {
    countUnreadCancellations: vi.fn(),
    listCancellationsForAdmin: vi.fn(),
    updateCancellationModeration: vi.fn(),
  };
  const reviews = {
    countUnreadAdminNotes: vi.fn(),
    listAdminNotesForAdmin: vi.fn(),
    updateAdminNoteModeration: vi.fn(),
  };
  const chat = {
    disconnectUser: vi.fn(),
    listConversationsForAdmin: vi.fn(),
    listMessages: vi.fn(),
  };
  const adminId = '22222222-2222-4222-8222-222222222201';
  const targetId = '22222222-2222-4222-8222-222222222202';
  let app: INestApplication<Server>;
  let categories: CategoriesService;
  let categoryRepo: Repository<ServiceCategory>;
  let adminToken: string;
  let clientToken: string;
  let uploadDir: string;
  let outsideDir: string;
  const createdIds: string[] = [];

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/core_test'
    ) {
      throw new Error('Admin E2E requires local core_test');
    }
    uploadDir = await mkdtemp(join(tmpdir(), 'absher-admin-e2e-'));
    outsideDir = await mkdtemp(join(tmpdir(), 'absher-admin-outside-'));
    await symlink(outsideDir, join(uploadDir, 'external.png'), 'junction');
    for (const extension of ['jpg', 'webp']) {
      await writeFile(
        join(uploadDir, `sample.${extension}`),
        Buffer.from('test fixture'),
      );
    }
    await writeFile(
      join(uploadDir, 'sample.png'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(UsersService)
      .useValue(users)
      .overrideProvider(PostsService)
      .useValue(posts)
      .overrideProvider(ProvidersService)
      .useValue(providers)
      .overrideProvider(OffersService)
      .useValue(offers)
      .overrideProvider(ReviewsService)
      .useValue(reviews)
      .overrideProvider(ChatService)
      .useValue(chat)
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        verificationDir: uploadDir,
        maxFileSizeBytes: 5 * 1024 * 1024,
      })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    categories = app.get(CategoriesService);
    categoryRepo = app.get(getRepositoryToken(ServiceCategory));
    const jwt = new JwtService({ secret: process.env.JWT_SECRET });
    adminToken = jwt.sign({
      sub: adminId,
      email: 'admin@example.test',
      role: 'admin',
    });
    clientToken = jwt.sign({
      sub: targetId,
      email: 'client@example.test',
      role: 'client',
    });
  });

  beforeEach(() => vi.clearAllMocks());

  afterEach(async () => {
    if (createdIds.length) await categoryRepo.delete(createdIds.splice(0));
  });

  afterAll(async () => {
    await app?.close();
    if (uploadDir) {
      await unlink(join(uploadDir, 'sample.png'));
      await unlink(join(uploadDir, 'sample.jpg'));
      await unlink(join(uploadDir, 'sample.webp'));
      await unlink(join(uploadDir, 'external.png'));
      await rmdir(uploadDir);
    }
    if (outsideDir) await rmdir(outsideDir);
  });

  it('reads both active and inactive categories from the real CategoriesService', async () => {
    const created = await categories.create({
      nameAr: 'اختبار الإدارة',
      nameEn: 'Admin Test',
      slug: `admin-${randomUUID()}`,
      iconName: 'tool',
    });
    createdIds.push(created.id);
    await categories.update(created.id, { isActive: false });

    const result = await request(app.getHttpServer())
      .get('/v1/admin/categories')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(result.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: created.id, isActive: false }),
      ]),
    );

    const publicList = await request(app.getHttpServer())
      .get('/v1/categories')
      .expect(200);
    expect(publicList.body.data).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: created.id })]),
    );
    await request(app.getHttpServer()).get('/v1/admin/categories').expect(401);
    await request(app.getHttpServer())
      .get('/v1/admin/categories')
      .auth(clientToken, { type: 'bearer' })
      .expect(403);
  });

  it('serves overview, users, and posts through mocked owner services', async () => {
    users.getUserOverviewCounts.mockResolvedValue({
      totalUsers: 3,
      clientsCount: 2,
      providersCount: 1,
      suspendedProvidersCount: 0,
    });
    posts.getPostOverviewCounts.mockResolvedValue({
      openPostsCount: 1,
      activePostsCount: 0,
      completedPostsCount: 2,
      cancelledPostsCount: 0,
    });
    providers.countPendingVerifications.mockResolvedValue(1);
    offers.countUnreadCancellations.mockResolvedValue(2);
    reviews.countUnreadAdminNotes.mockResolvedValue(3);
    users.listUsersForAdmin.mockResolvedValue({
      data: [],
      total: 0,
      page: 2,
      limit: 5,
    });
    posts.listPostsForAdmin.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 10,
    });

    const overview = await request(app.getHttpServer())
      .get('/v1/admin/overview')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(overview.body).toMatchObject({
      unreadModerationCount: 5,
      pendingVerificationsCount: 1,
    });
    const usersResult = await request(app.getHttpServer())
      .get('/v1/admin/users?role=client&isSuspended=false&page=2&limit=5')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(usersResult.body).toEqual({ data: [], total: 0, page: 2, limit: 5 });
    expect(users.listUsersForAdmin).toHaveBeenCalledWith({
      role: 'client',
      isSuspended: false,
      search: undefined,
      page: 2,
      limit: 5,
    });
    users.listUsersForAdmin.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    await request(app.getHttpServer())
      .get('/v1/admin/users')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(users.listUsersForAdmin).toHaveBeenLastCalledWith({
      role: 'all',
      isSuspended: undefined,
      search: undefined,
      page: 1,
      limit: 20,
    });
    const postsResult = await request(app.getHttpServer())
      .get('/v1/admin/posts?status=open&page=1&limit=10')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(postsResult.body).toEqual({
      data: [],
      total: 0,
      page: 1,
      limit: 10,
    });
  });

  it('validates filters and blocks non-admin access', async () => {
    await request(app.getHttpServer())
      .get('/v1/admin/users?isSuspended=not-boolean')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/posts?limit=51')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/posts?categoryId=invalid')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/users?role=admin&page=0')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/overview')
      .auth(clientToken, { type: 'bearer' })
      .expect(403);
  });

  it('prevents self-suspension, validates the body, and maps a mocked owner result', async () => {
    await request(app.getHttpServer())
      .patch(`/v1/admin/users/${adminId}/suspend`)
      .auth(adminToken, { type: 'bearer' })
      .send({ isSuspended: true })
      .expect(403);
    expect(users.setSuspension).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .patch(`/v1/admin/users/${targetId}/suspend`)
      .auth(adminToken, { type: 'bearer' })
      .send({ isSuspended: 'true' })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/v1/admin/users/${targetId}/suspend`)
      .auth(adminToken, { type: 'bearer' })
      .send({ isSuspended: true, reason: 'x'.repeat(301) })
      .expect(400);
    users.setSuspension.mockResolvedValue({
      id: targetId,
      fullName: 'Client',
      email: 'client@example.test',
      phone: '1',
      role: 'client',
      city: 'Damascus',
      avatarUrl: null,
      isSuspended: true,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      passwordHash: 'private',
    });
    const result = await request(app.getHttpServer())
      .patch(`/v1/admin/users/${targetId}/suspend`)
      .auth(adminToken, { type: 'bearer' })
      .send({ isSuspended: true, reason: 'Policy violation' })
      .expect(200);
    expect(result.body).toMatchObject({ id: targetId, isSuspended: true });
    expect(result.body).not.toHaveProperty('passwordHash');
    expect(users.setSuspension).toHaveBeenCalledWith(targetId, true);
  });

  it('validates and delegates the verification list filters (mocked ProvidersService)', async () => {
    providers.listVerifications.mockResolvedValue({
      data: [],
      total: 0,
      page: 2,
      limit: 5,
    });
    const result = await request(app.getHttpServer())
      .get('/v1/admin/verifications?status=rejected&sort=newest&page=2&limit=5')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(result.body).toEqual({ data: [], total: 0, page: 2, limit: 5 });
    expect(providers.listVerifications).toHaveBeenCalledWith({
      status: 'rejected',
      sort: 'newest',
      page: 2,
      limit: 5,
    });
    providers.listVerifications.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    await request(app.getHttpServer())
      .get('/v1/admin/verifications')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(providers.listVerifications).toHaveBeenLastCalledWith({
      status: 'pending',
      sort: 'oldest',
      page: 1,
      limit: 20,
    });
    await request(app.getHttpServer())
      .get('/v1/admin/verifications?sort=oldest')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    await request(app.getHttpServer())
      .get('/v1/admin/verifications?status=unknown')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/verifications?sort=invalid')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/verifications?limit=51')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/verifications')
      .expect(401);
    await request(app.getHttpServer())
      .get('/v1/admin/verifications')
      .auth(clientToken, { type: 'bearer' })
      .expect(403);
  });

  it('streams only safe private documents to Admins (mocked document key)', async () => {
    const submissionId = '44444444-4444-4444-8444-444444444401';
    const staleSubmissionId = '44444444-4444-4444-8444-444444444499';
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: 'sample.png',
      submissionId,
    });
    const result = await request(app.getHttpServer())
      .get(
        `/v1/admin/verifications/${targetId}/document?submissionId=${submissionId}`,
      )
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(result.headers['content-type']).toMatch(/^image\/png/);
    expect(result.headers['cache-control']).toBe('private, no-store');
    await request(app.getHttpServer())
      .get(
        `/v1/admin/verifications/${targetId}/document?submissionId=${staleSubmissionId}`,
      )
      .auth(adminToken, { type: 'bearer' })
      .expect(409);
    await request(app.getHttpServer())
      .get(
        `/v1/admin/verifications/${targetId}/document?submissionId=not-a-uuid`,
      )
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    for (const [extension, mime] of [
      ['jpg', 'image/jpeg'],
      ['webp', 'image/webp'],
    ]) {
      providers.getVerificationDocumentInfo.mockResolvedValue({
        key: `sample.${extension}`,
        submissionId,
      });
      const image = await request(app.getHttpServer())
        .get(`/v1/admin/verifications/${targetId}/document`)
        .auth(adminToken, { type: 'bearer' })
        .expect(200);
      expect(image.headers['content-type']).toBe(mime);
      expect(image.headers['cache-control']).toBe('private, no-store');
    }
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: 'external.png',
      submissionId,
    });
    await request(app.getHttpServer())
      .get(`/v1/admin/verifications/${targetId}/document`)
      .auth(adminToken, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .get(`/v1/admin/verifications/${targetId}/document`)
      .auth(clientToken, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .get(`/v1/admin/verifications/${targetId}/document`)
      .expect(401);
    await request(app.getHttpServer())
      .get('/v1/admin/verifications/invalid/document')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: '../sample.png',
      submissionId,
    });
    await request(app.getHttpServer())
      .get(`/v1/admin/verifications/${targetId}/document`)
      .auth(adminToken, { type: 'bearer' })
      .expect(404);
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: 'missing.webp',
      submissionId,
    });
    await request(app.getHttpServer())
      .get(`/v1/admin/verifications/${targetId}/document`)
      .auth(adminToken, { type: 'bearer' })
      .expect(404);
  });

  it('reviews verification via ProvidersService with validation and auth checks', async () => {
    const submissionId = '44444444-4444-4444-8444-444444444401';
    providers.setVerificationResult.mockResolvedValue({
      userId: targetId,
      fullName: 'Provider',
      email: 'provider@example.test',
      phone: '1',
      city: 'Damascus',
      bio: null,
      verificationStatus: 'verified',
      hasIdDocument: true,
      submissionId,
      submittedAt: '2026-12-01T00:00:00.000Z',
      verificationRejectionReason: null,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    const result = await request(app.getHttpServer())
      .patch(`/v1/admin/verifications/${targetId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ submissionId, status: 'verified' })
      .expect(200);
    expect(result.body).toMatchObject({
      userId: targetId,
      submissionId,
      submittedAt: '2026-12-01T00:00:00.000Z',
      verificationStatus: 'verified',
    });
    expect(providers.setVerificationResult).toHaveBeenCalledWith(
      targetId,
      'verified',
      undefined,
      submissionId,
    );
    await request(app.getHttpServer())
      .patch(`/v1/admin/verifications/${targetId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ status: 'verified' })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/v1/admin/verifications/${targetId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ submissionId: 'not-a-uuid', status: 'verified' })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/v1/admin/verifications/${targetId}`)
      .auth(clientToken, { type: 'bearer' })
      .send({ submissionId, status: 'verified' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/v1/admin/verifications/${targetId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ submissionId, status: 'rejected', reason: '  ' })
      .expect(400);
  });

  it('propagates provider DB errors on verification review', async () => {
    const submissionId = '44444444-4444-4444-8444-444444444401';
    providers.setVerificationResult.mockRejectedValue(
      new NotFoundException('Provider not found'),
    );
    await request(app.getHttpServer())
      .patch(`/v1/admin/verifications/${targetId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ submissionId, status: 'rejected', reason: 'Incorrect image' })
      .expect(404);
  });

  it('delegates single-type moderation pages and validates Admin filters', async () => {
    const note = moderationItem(
      '11111111-1111-4111-8111-111111111101',
      'admin_note',
      '2026-12-01T00:00:00.000Z',
    );
    reviews.listAdminNotesForAdmin.mockResolvedValue({
      items: [note],
      total: 3,
    });
    const result = await request(app.getHttpServer())
      .get(
        '/v1/admin/moderation?type=admin_note&adminStatus=unread&page=2&limit=1',
      )
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(result.body).toEqual({ data: [note], total: 3, page: 2, limit: 1 });
    expect(reviews.listAdminNotesForAdmin).toHaveBeenCalledWith({
      adminStatus: 'unread',
      page: 2,
      limit: 1,
    });
    expect(offers.listCancellationsForAdmin).not.toHaveBeenCalled();

    const cancellation = moderationItem(
      '11111111-1111-4111-8111-111111111102',
      'cancellation',
      '2026-12-01T00:00:00.000Z',
    );
    offers.listCancellationsForAdmin.mockResolvedValue({
      items: [cancellation],
      total: 1,
    });
    await request(app.getHttpServer())
      .get('/v1/admin/moderation?type=cancellation')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(offers.listCancellationsForAdmin).toHaveBeenCalledWith({
      adminStatus: undefined,
      page: 1,
      limit: 20,
    });

    await request(app.getHttpServer())
      .get('/v1/admin/moderation?type=unknown')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/moderation?adminStatus=unknown')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/v1/admin/moderation?limit=51')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer()).get('/v1/admin/moderation').expect(401);
    await request(app.getHttpServer())
      .get('/v1/admin/moderation')
      .auth(clientToken, { type: 'bearer' })
      .expect(403);
  });

  it('merges source prefixes into a globally ordered mixed page', async () => {
    const c5 = moderationItem(
      '11111111-1111-4111-8111-111111111105',
      'cancellation',
      '2026-12-05T00:00:00.000Z',
    );
    const c3 = moderationItem(
      '11111111-1111-4111-8111-111111111103',
      'cancellation',
      '2026-12-03T00:00:00.000Z',
    );
    const n4 = moderationItem(
      '11111111-1111-4111-8111-111111111104',
      'admin_note',
      '2026-12-04T00:00:00.000Z',
    );
    const n2 = moderationItem(
      '11111111-1111-4111-8111-111111111102',
      'admin_note',
      '2026-12-02T00:00:00.000Z',
    );
    offers.listCancellationsForAdmin.mockResolvedValue({
      items: [c5, c3],
      total: 2,
    });
    reviews.listAdminNotesForAdmin.mockResolvedValue({
      items: [n4, n2],
      total: 2,
    });
    const result = await request(app.getHttpServer())
      .get('/v1/admin/moderation?type=all&adminStatus=unread&page=2&limit=2')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(result.body.data.map((entry: { id: string }) => entry.id)).toEqual([
      c3.id,
      n2.id,
    ]);
    expect(result.body).toMatchObject({ total: 4, page: 2, limit: 2 });
    expect(offers.listCancellationsForAdmin).toHaveBeenCalledWith({
      adminStatus: 'unread',
      page: 1,
      limit: 4,
    });
    expect(reviews.listAdminNotesForAdmin).toHaveBeenCalledWith({
      adminStatus: 'unread',
      page: 1,
      limit: 4,
    });
  });

  it('updates only the owning moderation service and validates type, ID, and body', async () => {
    const id = '11111111-1111-4111-8111-111111111101';
    const note = moderationItem(id, 'admin_note', '2026-12-01T00:00:00.000Z');
    reviews.updateAdminNoteModeration.mockResolvedValue(note);
    offers.updateCancellationModeration.mockResolvedValue({
      ...note,
      type: 'cancellation',
    });
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/admin_note/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'reviewed', adminActionLog: 'Checked' })
      .expect(200);
    expect(reviews.updateAdminNoteModeration).toHaveBeenCalledWith(
      id,
      'reviewed',
      'Checked',
    );
    expect(offers.updateCancellationModeration).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/cancellation/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'action_taken' })
      .expect(200);
    expect(offers.updateCancellationModeration).toHaveBeenCalledWith(
      id,
      'action_taken',
      undefined,
    );
    expect(users.setSuspension).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/all/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'reviewed' })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/v1/admin/moderation/admin_note/invalid')
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'reviewed' })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/admin_note/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'unread' })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/admin_note/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'reviewed', adminActionLog: 'x'.repeat(501) })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/admin_note/${id}`)
      .auth(clientToken, { type: 'bearer' })
      .send({ adminStatus: 'reviewed' })
      .expect(403);
    reviews.updateAdminNoteModeration.mockRejectedValue(
      new NotFoundException('Note not found'),
    );
    await request(app.getHttpServer())
      .patch(`/v1/admin/moderation/admin_note/${id}`)
      .auth(adminToken, { type: 'bearer' })
      .send({ adminStatus: 'reviewed' })
      .expect(404);
  });

  it('returns VALIDATION_FAILED when unified pagination exceeds 1000', async () => {
    const response = await request(app.getHttpServer())
      .get('/v1/admin/moderation?type=all&page=21&limit=50')
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(offers.listCancellationsForAdmin).not.toHaveBeenCalled();
    expect(reviews.listAdminNotesForAdmin).not.toHaveBeenCalled();
  });

  it('accepts the 1000 boundary and deeper single-type pages over HTTP', async () => {
    offers.listCancellationsForAdmin.mockResolvedValue({ items: [], total: 0 });
    reviews.listAdminNotesForAdmin.mockResolvedValue({ items: [], total: 0 });
    await request(app.getHttpServer())
      .get('/v1/admin/moderation?type=all&page=20&limit=50')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(offers.listCancellationsForAdmin).toHaveBeenCalledWith({
      adminStatus: undefined,
      page: 1,
      limit: 1000,
    });
    await request(app.getHttpServer())
      .get('/v1/admin/moderation?type=admin_note&page=21&limit=50')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(reviews.listAdminNotesForAdmin).toHaveBeenLastCalledWith({
      adminStatus: undefined,
      page: 21,
      limit: 50,
    });
  });
});
