import { createHash, randomUUID } from 'node:crypto';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JwtService } from '@nestjs/jwt';
import { uploadConfig } from '../src/config/upload.config.js';
import type { Server } from 'node:http';
import { DataSource, In } from 'typeorm';
import { User } from '../src/users/entities/user.entity.js';
import { UsersService } from '../src/users/users.service.js';
import { ProviderProfile } from '../src/providers/entities/provider-profile.entity.js';
import { ProvidersService } from '../src/providers/providers.service.js';
import type { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Queue } from 'bullmq';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';
import request from 'supertest';
import { configureApp } from '@absher/common';
import { AppModule } from '../src/app.module.js';
import { ServiceCategory } from '../src/categories/entities/service-category.entity.js';
import { JobPost } from '../src/posts/entities/job-post.entity.js';
import { Offer } from '../src/offers/entities/offer.entity.js';
import { PostNotificationRelay } from '../src/posts/post-notification-relay.service.js';
import { PostsService } from '../src/posts/posts.service.js';

describe('Core App (e2e)', () => {
  let app: INestApplication<Server>;
  let uploadDir: string;

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'absher-verification-'));
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        verificationDir: uploadDir,
        maxFileSizeBytes: 5 * 1024 * 1024,
      })
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(async () => {
    const db = app.get(DataSource);
    if (
      !new URL((db.options as { url: string }).url).pathname.endsWith('_test')
    ) {
      throw new Error('Refusing to truncate a non-test core database');
    }
    await db.query(
      'TRUNCATE notification_outbox, users, service_categories RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    await app?.close();
    if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
  });

  it('registers a provider, rotates refresh on use, and revokes it on logout', async () => {
    const db = app.get(DataSource);
    const email = `${randomUUID()}@example.com`;
    const registration = {
      fullName: 'Test Provider',
      email,
      phone: randomUUID().slice(0, 18),
      city: 'Riyadh',
      password: 'StrongTestPass123!',
      bio: 'Test bio',
    };
    const http = request(app.getHttpServer());
    const cookie = (response: { headers: Record<string, unknown> }): string => {
      const headers = response.headers['set-cookie'] as string[];
      expect(headers[0]).toContain('HttpOnly');
      expect(headers[0]).toContain('Path=/v1/auth');
      return headers[0].split(';')[0];
    };
    try {
      const created = await http
        .post('/v1/auth/register/provider')
        .send(registration)
        .expect(201);
      expect(created.body.user).toMatchObject({ email, role: 'provider' });
      expect(created.body.user).not.toHaveProperty('passwordHash');
      expect(created.body).not.toHaveProperty('refreshToken');
      expect(
        await db
          .getRepository(ProviderProfile)
          .findOneBy({ userId: created.body.user.id }),
      ).toMatchObject({ verificationStatus: 'unverified', bio: 'Test bio' });
      const loggedIn = await http
        .post('/v1/auth/login')
        .send({
          email: ` ${email.toUpperCase()} `,
          password: registration.password,
        })
        .expect(200);
      const oldCookie = cookie(loggedIn);
      const refreshed = await http
        .post('/v1/auth/refresh')
        .set('Cookie', oldCookie)
        .expect(200);
      const newCookie = cookie(refreshed);
      expect(newCookie).not.toBe(oldCookie);
      const replay = await http
        .post('/v1/auth/refresh')
        .set('Cookie', oldCookie)
        .expect(401);
      expect(replay.headers['set-cookie']).toBeUndefined();
      await http
        .post('/v1/auth/logout')
        .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
        .set('Cookie', newCookie)
        .expect(204);
      await http.post('/v1/auth/refresh').set('Cookie', newCookie).expect(401);
      const secondLogin = await http
        .post('/v1/auth/login')
        .send({ email, password: registration.password })
        .expect(200);
      const expiredCookie = cookie(secondLogin);
      const userRepo = db.getRepository(User);
      const userId: string = created.body.user.id;
      const refreshTokenHash = createHash('sha256')
        .update(expiredCookie.split('=')[1])
        .digest('hex');
      expect(await userRepo.findOneBy({ id: userId })).toMatchObject({
        refreshTokenHash,
      });
      await userRepo.update(userId, { refreshTokenExpiresAt: new Date(0) });
      const expired = await http
        .post('/v1/auth/refresh')
        .set('Cookie', expiredCookie)
        .expect(401);
      expect(cookie(expired)).toBe('absher_refresh_token=');
      expect(await userRepo.findOneBy({ id: userId })).toMatchObject({
        refreshTokenHash: null,
        refreshTokenExpiresAt: null,
      });

      // Exercise the real SQL predicates, not only the auth service mocks.
      const usersService = app.get(UsersService);
      const winningSession = {
        refreshTokenHash: createHash('sha256')
          .update(randomUUID())
          .digest('hex'),
        refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
      };
      const losingSession = {
        refreshTokenHash: createHash('sha256')
          .update(randomUUID())
          .digest('hex'),
        refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
      };
      await userRepo.update(userId, {
        refreshTokenHash,
        refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
      });
      const rotations = await Promise.all([
        usersService.rotateRefreshSession(
          userId,
          refreshTokenHash,
          winningSession,
        ),
        usersService.rotateRefreshSession(
          userId,
          refreshTokenHash,
          losingSession,
        ),
      ]);
      expect(rotations.filter(Boolean)).toHaveLength(1);
      const winner = rotations[0] ? winningSession : losingSession;
      await usersService.clearExpiredRefreshSession(userId, refreshTokenHash);
      expect(await userRepo.findOneBy({ id: userId })).toMatchObject(winner);
      // Even an expired replacement must not be cleared by a stale hash.
      await userRepo.update(userId, { refreshTokenExpiresAt: new Date(0) });
      await usersService.clearExpiredRefreshSession(userId, refreshTokenHash);
      expect(await userRepo.findOneBy({ id: userId })).toMatchObject({
        refreshTokenHash: winner.refreshTokenHash,
      });
      await usersService.clearExpiredRefreshSession(
        userId,
        winner.refreshTokenHash,
      );
      expect(await userRepo.findOneBy({ id: userId })).toMatchObject({
        refreshTokenHash: null,
        refreshTokenExpiresAt: null,
      });

      const beforeSuspension = await http
        .post('/v1/auth/login')
        .send({ email, password: registration.password })
        .expect(200);
      const suspendedCookie = cookie(beforeSuspension);
      await app.get(UsersService).setSuspension(userId, true);
      expect(await userRepo.findOneBy({ id: userId })).toMatchObject({
        isSuspended: true,
        refreshTokenHash: null,
        refreshTokenExpiresAt: null,
      });
      await http
        .post('/v1/auth/refresh')
        .set('Cookie', suspendedCookie)
        .expect(401);
      const suspendedLogin = await http
        .post('/v1/auth/login')
        .send({ email, password: registration.password })
        .expect(200);
      expect(suspendedLogin.body.user.isSuspended).toBe(true);

      const bearer = `Bearer ${suspendedLogin.body.accessToken}`;
      const submit = () =>
        http.post('/v1/providers/me/verification').set('Authorization', bearer);
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBXsAAAAASUVORK5CYII=',
        'base64',
      );
      await submit()
        .attach('file', Buffer.from('not an image'), {
          filename: 'spoofed.jpg',
          contentType: 'image/jpeg',
        })
        .expect(400);
      await submit()
        .attach('file', Buffer.alloc(5 * 1024 * 1024 + 1), {
          filename: 'too-large.png',
          contentType: 'image/png',
        })
        .expect(413);
      const providers = app.get(ProvidersService);
      await expect(
        providers.setVerificationResult(userId, 'verified'),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        providers.setVerificationResult(userId, 'rejected', '  '),
      ).rejects.toMatchObject({ status: 400 });
      const uploaded = await submit().attach('file', png, 'id.png').expect(200);
      expect(uploaded.body).toMatchObject({
        hasIdDocument: true,
        verificationStatus: 'pending',
      });
      const previousKey = await providers.getVerificationDocumentKey(userId);
      const adminId = randomUUID();
      const adminBearer = `Bearer ${new JwtService({
        secret: process.env.JWT_SECRET,
      }).sign({
        sub: adminId,
        role: 'admin',
        email: 'admin@example.test',
      })}`;
      await http
        .get(`/v1/admin/verifications/${userId}/document`)
        .set('Authorization', bearer)
        .expect(403);
      const viewed = await http
        .get(`/v1/admin/verifications/${userId}/document`)
        .set('Authorization', adminBearer)
        .expect(200);
      const reviewedVersion = viewed.headers['x-document-version'];
      expect(reviewedVersion).toMatch(/^[a-f0-9]{64}$/);
      expect(viewed.headers['cache-control']).toBe('private, no-store');
      expect(previousKey).toEqual(expect.any(String));
      const pending = await providers.listVerifications({
        status: 'pending',
        page: 1,
        limit: 50,
      });
      expect(pending.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ userId, verificationStatus: 'pending' }),
        ]),
      );
      expect(
        await providers.countPendingVerifications(),
      ).toBeGreaterThanOrEqual(1);
      expect(
        await providers.setVerificationResult(
          userId,
          'rejected',
          'Retake the photo',
        ),
      ).toMatchObject({
        verificationStatus: 'rejected',
        verificationRejectionReason: 'Retake the photo',
      });
      const resubmitted = await submit()
        .attach('file', png, 'id.png')
        .expect(200);
      expect(resubmitted.body).toMatchObject({
        verificationStatus: 'pending',
        verificationRejectionReason: null,
      });
      const replacementKey = await providers.getVerificationDocumentKey(userId);
      expect(replacementKey).not.toBe(previousKey);
      await expect(access(join(uploadDir, previousKey!))).rejects.toMatchObject(
        { code: 'ENOENT' },
      );
      await expect(
        access(join(uploadDir, replacementKey!)),
      ).resolves.toBeUndefined();
      const publicProfile = await http
        .get(`/v1/providers/${userId}`)
        .set('Authorization', bearer)
        .expect(200);
      for (const key of [
        'idDocumentUrl',
        'hasIdDocument',
        'verificationRejectionReason',
        'phone',
      ])
        expect(publicProfile.body).not.toHaveProperty(key);
      for (const status of ['verified', 'rejected']) {
        await http
          .patch(`/v1/admin/verifications/${userId}`)
          .set('Authorization', adminBearer)
          .send({
            status,
            documentVersion: reviewedVersion,
            reason: 'Reviewed old upload',
          })
          .expect(409);
      }
      expect((await providers.getProfile(userId)).verificationStatus).toBe(
        'pending',
      );
      const currentDocument = await http
        .get(`/v1/admin/verifications/${userId}/document`)
        .set('Authorization', adminBearer)
        .expect(200);
      const approved = await http
        .patch(`/v1/admin/verifications/${userId}`)
        .set('Authorization', adminBearer)
        .send({
          status: 'verified',
          documentVersion: currentDocument.headers['x-document-version'],
        })
        .expect(200);
      expect(approved.body).toMatchObject({
        verificationStatus: 'verified',
        verificationRejectionReason: null,
      });
      await submit().attach('file', png, 'id.png').expect(409);
    } finally {
      const user = await db.getRepository(User).findOneBy({ email });
      if (user) {
        await db.getRepository(ProviderProfile).delete({ userId: user.id });
        await db.getRepository(User).delete(user.id);
      }
    }
  });

  it('rejects a supplied role and passwords over 72 UTF-8 bytes', async () => {
    const http = request(app.getHttpServer());
    const body = {
      fullName: 'Test Client',
      email: `${randomUUID()}@example.com`,
      phone: randomUUID().slice(0, 18),
      city: 'Riyadh',
      password: 'StrongTestPass123!',
    };
    await http
      .post('/v1/auth/register/client')
      .send({ ...body, role: 'admin' })
      .expect(400);
    await http
      .post('/v1/auth/register/client')
      .send({ ...body, password: 'ع'.repeat(37) })
      .expect(400);
  });

  it('paginates open posts without leaking private data and enforces work transitions', async () => {
    const db = app.get(DataSource);
    const http = request(app.getHttpServer());
    const users = db.getRepository(User);
    const usersService = app.get(UsersService);
    const initialCounts = await usersService.getUserOverviewCounts();
    const profiles = db.getRepository(ProviderProfile);
    const posts = db.getRepository(JobPost);
    const city = `Test ${randomUUID()}`;
    const ids: string[] = [];
    const category = await db.getRepository(ServiceCategory).save({
      nameAr: 'اختبار',
      nameEn: 'Test',
      slug: `test-${randomUUID()}`,
      iconName: 'test',
      isActive: true,
    });
    const register = async (role: 'client' | 'provider') => {
      const result = await http
        .post(`/v1/auth/register/${role}`)
        .send({
          fullName: 'Test User',
          city,
          email: `${randomUUID()}@example.com`,
          phone: randomUUID().slice(0, 18),
          password: 'StrongTestPassword123!',
        })
        .expect(201);
      ids.push(result.body.user.id);
      return {
        id: result.body.user.id as string,
        email: result.body.user.email as string,
        bearer: `Bearer ${result.body.accessToken}`,
      };
    };
    try {
      const client = await register('client');
      const provider = await register('provider');
      const stranger = await register('provider');
      const admin = await users.save(
        users.create({
          fullName: 'Test Admin',
          email: `${randomUUID()}@example.com`,
          phone: randomUUID().slice(0, 18),
          city,
          role: 'admin',
          passwordHash: 'unused-test-hash',
        }),
      );
      ids.push(admin.id);
      const counts = await usersService.getUserOverviewCounts();
      expect(counts).toMatchObject({
        totalUsers: initialCounts.totalUsers + 3,
        clientsCount: initialCounts.clientsCount + 1,
        providersCount: initialCounts.providersCount + 2,
      });
      const providerSearch = await usersService.listUsersForAdmin({
        role: 'provider',
        search: provider.email.toUpperCase(),
        page: 1,
        limit: 10,
      });
      expect(providerSearch.total).toBe(1);
      expect(providerSearch.data[0]).toMatchObject({
        id: provider.id,
        verificationStatus: 'unverified',
        avgRating: 0,
        completedJobsCount: 0,
      });
      expect(providerSearch.data[0]).not.toHaveProperty('passwordHash');
      expect(providerSearch.data[0]).not.toHaveProperty('refreshTokenHash');
      const clientSearch = await usersService.listUsersForAdmin({
        role: 'client',
        search: client.email,
        page: 1,
        limit: 10,
      });
      expect(clientSearch.data).toEqual([
        expect.objectContaining({
          id: client.id,
          verificationStatus: null,
          avgRating: null,
          completedJobsCount: null,
        }),
      ]);
      expect(
        (
          await usersService.listUsersForAdmin({
            role: 'all',
            search: admin.email,
            page: 1,
            limit: 10,
          })
        ).total,
      ).toBe(0);
      const payload = {
        categoryId: category.id,
        description: 'Please test my service post',
        city,
        area: 'Test Area',
        maxPrice: 20,
        timingType: 'asap',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        exactAddress: 'Private address',
        latitude: 24.7,
        longitude: 46.7,
      };
      await usersService.setSuspension(client.id, true);
      await http
        .post('/v1/posts')
        .set('Authorization', client.bearer)
        .send(payload)
        .expect(403);
      await usersService.setSuspension(client.id, false);
      await http
        .post('/v1/posts')
        .set('Authorization', client.bearer)
        .send({ ...payload, longitude: null })
        .expect(400);
      await http
        .post('/v1/posts')
        .set('Authorization', client.bearer)
        .send({ ...payload, expiresAt: new Date(0).toISOString() })
        .expect(400);
      for (const maxPrice of [1e-7, 5e-324, 12.345]) {
        const invalid = await http
          .post('/v1/posts')
          .set('Authorization', client.bearer)
          .send({ ...payload, maxPrice })
          .expect(400);
        expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
        expect(invalid.body.error.details).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ field: 'maxPrice' }),
          ]),
        );
      }
      const futureScheduledAt = new Date(Date.now() + 7200_000).toISOString();
      for (const timing of [
        { timingType: 'asap', scheduledAt: futureScheduledAt },
        { timingType: 'scheduled', scheduledAt: futureScheduledAt },
        {
          timingType: 'scheduled',
          expiresAt: null,
          scheduledAt: new Date(0).toISOString(),
        },
      ]) {
        await http
          .post('/v1/posts')
          .set('Authorization', client.bearer)
          .send({ ...payload, ...timing })
          .expect(400);
      }
      const scheduled = await http
        .post('/v1/posts')
        .set('Authorization', client.bearer)
        .send({
          ...payload,
          timingType: 'scheduled',
          expiresAt: null,
          scheduledAt: futureScheduledAt,
        })
        .expect(201);
      expect(scheduled.body).toMatchObject({
        timingType: 'scheduled',
        scheduledAt: futureScheduledAt,
        expiresAt: null,
        exactAddress: payload.exactAddress,
        latitude: payload.latitude,
        longitude: payload.longitude,
      });
      await posts.delete(scheduled.body.id);
      await db
        .getRepository(ServiceCategory)
        .update(category.id, { isActive: false });
      await http
        .post('/v1/posts')
        .set('Authorization', client.bearer)
        .send(payload)
        .expect(404);
      await db
        .getRepository(ServiceCategory)
        .update(category.id, { isActive: true });
      const create = () =>
        http
          .post('/v1/posts')
          .set('Authorization', client.bearer)
          .send(payload)
          .expect(201);
      const first = await create();
      const second = await create();
      const expired = await create();
      await posts.update(expired.body.id, {
        expiresAt: new Date(Date.now() - 1000),
      });
      expect(first.headers.location).toBe(`/v1/posts/${first.body.id}`);
      const browse = () =>
        http.get('/v1/posts').set('Authorization', provider.bearer);
      for (const timestamp of [
        '2026-02-31T00:00:00.000000Z',
        '2025-02-29T00:00:00.000000Z',
      ]) {
        const cursor = Buffer.from(
          `newest|${timestamp}|${first.body.id}`,
        ).toString('base64url');
        await browse().query({ cursor }).expect(400);
        await http
          .get('/v1/posts/mine')
          .set('Authorization', client.bearer)
          .query({ cursor })
          .expect(400);
      }
      const page = await browse().query({ city, limit: 1 }).expect(200);
      expect(page.body.data).toHaveLength(1);
      expect(page.body.data[0]).not.toHaveProperty('exactAddress');
      const next = await browse()
        .query({ city, limit: 1, cursor: page.body.nextCursor })
        .expect(200);
      expect([page.body.data[0].id, next.body.data[0].id].sort()).toEqual(
        [first.body.id, second.body.id].sort(),
      );
      expect(next.body.nextCursor).toBeNull();
      await http
        .get(`/v1/posts/${expired.body.id}`)
        .set('Authorization', provider.bearer)
        .expect(404);
      await http
        .get(`/v1/posts/${expired.body.id}`)
        .set('Authorization', client.bearer)
        .expect(200);
      const id: string = first.body.id;
      await posts.update(id, {
        assignedProviderId: provider.id,
        status: 'assigned',
        assignedAt: new Date(),
      });
      await http
        .get(`/v1/posts/${id}`)
        .set('Authorization', stranger.bearer)
        .expect(404);
      const relay = app.get(PostNotificationRelay);
      await relay.beforeApplicationShutdown();
      const queue = app.get<Queue<NotificationJob>>(
        getQueueToken(NOTIFICATIONS_QUEUE),
      );
      const relayQueue = Reflect.get(relay, 'queue') as Queue<NotificationJob>;
      const enqueue = vi
        .spyOn(relayQueue, 'add')
        .mockRejectedValue(new Error('Simulated Redis outage'));
      const inserted: string[] = [];
      try {
        const depart = await http
          .post(`/v1/posts/${id}/depart`)
          .set('Authorization', provider.bearer)
          .expect(200);
        expect(depart.body).toMatchObject({
          status: 'on_the_way',
          exactAddress: 'Private address',
          latitude: 24.7,
          departedAt: expect.any(String),
        });
        const [pending] = (await db.query(
          `SELECT event_id, payload FROM notification_outbox WHERE payload->>'postId' = $1`,
          [id],
        )) as Array<{ event_id: string; payload: NotificationJob }>;
        expect(pending.payload).toMatchObject({
          type: 'provider.departed',
          recipientUserId: client.id,
        });
        inserted.push(pending.event_id);
        await relay.dispatchPending();
        const [failed] = await db.query(
          'SELECT attempts FROM notification_outbox WHERE event_id = $1',
          [pending.event_id],
        );
        expect(failed.attempts).toBeGreaterThan(0);
        enqueue.mockRestore();
        await db.query(
          'UPDATE notification_outbox SET next_attempt_at = NOW() WHERE event_id = $1',
          [pending.event_id],
        );
        await relay.dispatchPending();
        expect(
          await db.query(
            'SELECT event_id FROM notification_outbox WHERE event_id = $1',
            [pending.event_id],
          ),
        ).toHaveLength(0);
        const queued = await queue.getJob(`notify-${pending.event_id}`);
        expect(queued?.data).toMatchObject({
          eventId: pending.event_id,
          recipientUserId: client.id,
        });
        await queued?.remove();
      } finally {
        enqueue.mockRestore();
        if (inserted.length)
          await db.query(
            'DELETE FROM notification_outbox WHERE event_id = ANY($1::uuid[])',
            [inserted],
          );
      }
      const start = await http
        .post(`/v1/posts/${id}/start`)
        .set('Authorization', provider.bearer)
        .expect(200);
      expect(start.body).toMatchObject({
        status: 'in_progress',
        startedAt: expect.any(String),
      });
    } finally {
      for (const id of ids) {
        await posts.delete({ clientId: id });
        await profiles.delete({ userId: id });
        await users.delete(id);
      }
      await db.getRepository(ServiceCategory).delete(category.id);
    }
  });

  describe('review regressions', () => {
    const bearer = (sub: string, role: 'client' | 'provider' | 'admin') =>
      `Bearer ${new JwtService({ secret: process.env.JWT_SECRET }).sign({
        sub,
        role,
        email: `${role}@example.test`,
      })}`;

    const createUser = (role: 'client' | 'provider') => {
      const id = randomUUID();
      return app
        .get(DataSource)
        .getRepository(User)
        .save({
          id,
          fullName: `Test ${role}`,
          email: `${id}@example.test`,
          phone: id.slice(0, 18),
          city: 'Riyadh',
          role,
          passwordHash: 'unused-test-hash',
        });
    };

    // beforeEach truncates users and categories (cascading to the rest).
    const createPost = async (id: string = randomUUID()) => {
      const db = app.get(DataSource);
      const client = await createUser('client');
      const provider = await createUser('provider');
      const category = await db.getRepository(ServiceCategory).save({
        nameAr: 'اختبار',
        nameEn: 'Test',
        slug: `test-${randomUUID()}`,
        iconName: 'test',
        isActive: true,
      });
      await db.getRepository(JobPost).save({
        id,
        clientId: client.id,
        categoryId: category.id,
        description: 'Regression test post',
        city: 'Riyadh',
        area: 'Test area',
        maxPrice: '50.00',
        timingType: 'asap',
        expiresAt: new Date(Date.now() + 3600_000),
        status: 'open',
      });
      return { id, client, provider, category };
    };

    it('does not repeat or overwrite a verification review', async () => {
      const db = app.get(DataSource);
      const http = request(app.getHttpServer());
      // Stop polling so outbox rows stay in place to be counted.
      await app.get(PostNotificationRelay).beforeApplicationShutdown();
      const adminBearer = bearer(randomUUID(), 'admin');

      const createPending = async () => {
        const { id } = await createUser('provider');
        const key = `${randomUUID()}.png`;
        await db.getRepository(ProviderProfile).insert({
          userId: id,
          verificationStatus: 'pending',
          idDocumentUrl: key,
        });
        const documentVersion = createHash('sha256').update(key).digest('hex');
        return {
          id,
          review: (status: 'verified' | 'rejected', reason?: string) =>
            http
              .patch(`/v1/admin/verifications/${id}`)
              .set('Authorization', adminBearer)
              .send({ status, documentVersion, reason }),
          events: async () =>
            (
              await db.query(
                `SELECT event_id FROM notification_outbox
                 WHERE payload->>'recipientUserId' = $1`,
                [id],
              )
            ).length as number,
        };
      };

      const approved = await createPending();
      await approved.review('verified').expect(200);
      const repeated = await approved.review('verified').expect(200);
      expect(repeated.body.verificationStatus).toBe('verified');
      await approved.review('rejected', 'Too late').expect(409);
      expect(await approved.events()).toBe(1);

      const rejected = await createPending();
      await rejected.review('rejected', 'Blurry photo').expect(200);
      await rejected.review('rejected', ' Blurry photo ').expect(200);
      await rejected.review('rejected', 'Another reason').expect(409);
      await rejected.review('verified').expect(409);
      expect(await rejected.events()).toBe(1);
      expect(
        await app.get(ProvidersService).getProfile(rejected.id),
      ).toMatchObject({
        verificationStatus: 'rejected',
        verificationRejectionReason: 'Blurry photo',
      });

      const duplicate = await createPending();
      const same = await Promise.all([
        duplicate.review('verified'),
        duplicate.review('verified'),
      ]);
      expect(same.map(({ status }) => status)).toEqual([200, 200]);
      expect(await duplicate.events()).toBe(1);

      const contested = await createPending();
      const competing = await Promise.all([
        contested.review('verified'),
        contested.review('rejected', 'Blurry photo'),
      ]);
      expect(competing.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(await contested.events()).toBe(1);
    });

    it('counts offers when the post ID in the URL is uppercase', async () => {
      const db = app.get(DataSource);
      const http = request(app.getHttpServer());
      await app.get(PostNotificationRelay).beforeApplicationShutdown();
      const { id, client, provider } = await createPost(
        `abcdef${randomUUID().slice(6)}`,
      );
      await db.getRepository(Offer).save({
        postId: id,
        providerId: provider.id,
        status: 'accepted',
        offeredPrice: '40.00',
      });
      const path = `/v1/posts/${id.toUpperCase()}`;

      const detail = await http
        .get(path)
        .set('Authorization', bearer(client.id, 'client'))
        .expect(200);
      expect(detail.body).toMatchObject({ id, offersCount: 1 });

      await db.getRepository(JobPost).update(id, {
        status: 'assigned',
        assignedProviderId: provider.id,
        assignedAt: new Date(),
      });
      for (const action of ['depart', 'start']) {
        const advanced = await http
          .post(`${path}/${action}`)
          .set('Authorization', bearer(provider.id, 'provider'))
          .expect(200);
        expect(advanced.body).toMatchObject({ id, offersCount: 1 });
      }
      expect(
        await db.query(
          "SELECT event_id FROM notification_outbox WHERE payload->>'postId' = $1",
          [id],
        ),
      ).toHaveLength(1);
    });

    it('rejects NUL in body and query text, and ignores blank price filters', async () => {
      const http = request(app.getHttpServer());
      const { id, client, provider, category } = await createPost();
      const nulBody = await http
        .post('/v1/posts')
        .set('Authorization', bearer(client.id, 'client'))
        .send({
          categoryId: category.id,
          description: 'Please help\0 me today',
          city: 'Riyadh',
          area: 'Test area',
          maxPrice: 20,
          timingType: 'asap',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        })
        .expect(400);
      expect(nulBody.body.error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: [expect.objectContaining({ field: 'description' })],
      });

      const browse = (query: string) =>
        http
          .get(`/v1/posts?${query}`)
          .set('Authorization', bearer(provider.id, 'provider'));
      await browse('city=%00').expect(400);
      for (const query of ['maxPrice=', 'maxPrice=%20', 'minPrice=']) {
        const result = await browse(`city=Riyadh&${query}`).expect(200);
        expect(result.body.data).toEqual([expect.objectContaining({ id })]);
      }
      const filtered = await browse('city=Riyadh&maxPrice=0').expect(200);
      expect(filtered.body.data).toEqual([]);
    });
  });

  describe('admin post helpers', () => {
    const clientId = randomUUID();
    const providerId = randomUUID();
    const secondProviderId = randomUUID();
    const categoryId = randomUUID();
    const otherCategoryId = randomUUID();
    const city = `Admin test ${randomUUID()}`;
    const otherCity = `Other test ${randomUUID()}`;
    const categorySlug = `admin-test-${randomUUID()}`;
    const postIds = {
      open: randomUUID(),
      expired: randomUUID(),
      scheduled: randomUUID(),
      assigned: randomUUID(),
      onTheWay: randomUUID(),
      inProgress: randomUUID(),
      completed: randomUUID(),
      cancelled: randomUUID(),
    };
    const earlier = new Date('2025-01-01T00:00:00.000Z');
    const later = new Date('2025-01-02T00:00:00.000Z');
    let postsService: PostsService;
    let baseline: Record<string, number>;

    beforeEach(async () => {
      const db = app.get(DataSource);
      postsService = app.get(PostsService);
      baseline = {};

      await db.getRepository(User).save(
        [
          {
            id: clientId,
            fullName: 'Admin Test Client',
            role: 'client' as const,
          },
          {
            id: providerId,
            fullName: 'Admin Test Provider',
            role: 'provider' as const,
          },
          {
            id: secondProviderId,
            fullName: 'Second Test Provider',
            role: 'provider' as const,
          },
        ].map((user) => ({
          ...user,
          email: `${user.id}@example.test`,
          phone: user.id.slice(0, 18),
          city,
          passwordHash: 'private-test-hash',
        })),
      );
      await db.getRepository(ServiceCategory).save([
        {
          id: categoryId,
          nameAr: 'فئة اختبار',
          nameEn: 'Admin test',
          slug: categorySlug,
          iconName: 'test',
          isActive: true,
        },
        {
          id: otherCategoryId,
          nameAr: 'فئة أخرى',
          nameEn: 'Other test',
          slug: `other-${randomUUID()}`,
          iconName: 'test',
          isActive: true,
        },
      ]);
      const future = new Date(Date.now() + 3600_000);
      const past = new Date(Date.now() - 3600_000);
      const post = {
        clientId,
        categoryId,
        assignedProviderId: null,
        description: 'Admin test request',
        city,
        area: 'Test area',
        exactAddress: 'Private address',
        latitude: '24.700000',
        longitude: '46.700000',
        maxPrice: '123.45',
        timingType: 'asap' as const,
        scheduledAt: null,
        expiresAt: future,
        status: 'open' as const,
        createdAt: earlier,
      };
      await db.getRepository(JobPost).save([
        { ...post, id: postIds.open },
        { ...post, id: postIds.expired, expiresAt: past },
        {
          ...post,
          id: postIds.scheduled,
          timingType: 'scheduled',
          scheduledAt: future,
          expiresAt: null,
        },
        {
          ...post,
          id: postIds.assigned,
          status: 'assigned',
          assignedProviderId: providerId,
          expiresAt: past,
          createdAt: later,
        },
        {
          ...post,
          id: postIds.onTheWay,
          status: 'on_the_way',
          categoryId: otherCategoryId,
          assignedProviderId: providerId,
        },
        {
          ...post,
          id: postIds.inProgress,
          status: 'in_progress',
          city: otherCity,
          assignedProviderId: providerId,
        },
        {
          ...post,
          id: postIds.completed,
          status: 'completed',
          assignedProviderId: providerId,
        },
        { ...post, id: postIds.cancelled, status: 'cancelled' },
      ]);
      await db.getRepository(Offer).save([
        {
          postId: postIds.assigned,
          providerId,
          status: 'accepted',
          offeredPrice: '100.00',
        },
        {
          postId: postIds.assigned,
          providerId: secondProviderId,
          status: 'pending',
          offeredPrice: '110.00',
        },
        {
          postId: postIds.assigned,
          providerId,
          status: 'rejected',
          offeredPrice: '90.00',
        },
        {
          postId: postIds.assigned,
          providerId: secondProviderId,
          status: 'cancelled',
          offeredPrice: '80.00',
        },
        {
          postId: postIds.expired,
          providerId,
          status: 'pending',
          offeredPrice: '70.00',
        },
      ]);
    });

    afterEach(async () => {
      const db = app.get(DataSource);
      const ids = Object.values(postIds);
      await db.getRepository(Offer).delete({ postId: In(ids) });
      await db.getRepository(JobPost).delete({ id: In(ids) });
      await db.getRepository(ServiceCategory).delete({
        id: In([categoryId, otherCategoryId]),
      });
      await db.getRepository(User).delete({
        id: In([clientId, providerId, secondProviderId]),
      });
    });

    it('filters and paginates all posts using deterministic timestamp and ID ordering', async () => {
      const tiedIds = [
        postIds.open,
        postIds.expired,
        postIds.scheduled,
        postIds.completed,
        postIds.cancelled,
      ]
        .sort()
        .reverse();
      const expectedIds = [postIds.assigned, ...tiedIds];
      for (const page of [1, 2, 3, 4]) {
        const result = await postsService.listPostsForAdmin({
          city,
          categoryId,
          page,
          limit: 2,
        });
        expect(result).toMatchObject({ total: 6, page, limit: 2 });
        expect(result.data.map(({ id }) => id)).toEqual(
          expectedIds.slice((page - 1) * 2, page * 2),
        );
      }
      expect(
        (await postsService.listPostsForAdmin({ city, page: 1, limit: 20 }))
          .total,
      ).toBe(7);
      expect(
        (
          await postsService.listPostsForAdmin({
            categoryId,
            page: 1,
            limit: 20,
          })
        ).total,
      ).toBe(7);
      const onTheWay = await postsService.listPostsForAdmin({
        status: 'on_the_way',
        city,
        categoryId: otherCategoryId,
        page: 1,
        limit: 20,
      });
      expect(onTheWay.data.map(({ id }) => id)).toEqual([postIds.onTheWay]);
      expect(onTheWay.total).toBe(1);
      expect(
        await postsService.listPostsForAdmin({
          status: 'cancelled',
          city: otherCity,
          categoryId,
          page: 1,
          limit: 20,
        }),
      ).toEqual({ data: [], total: 0, page: 1, limit: 20 });
    });

    it('maps only the admin contract fields and counts pending and accepted offers', async () => {
      const assigned = await postsService.listPostsForAdmin({
        status: 'assigned',
        city,
        categoryId,
        page: 1,
        limit: 20,
      });
      expect(assigned).toEqual({
        data: [
          {
            id: postIds.assigned,
            clientId,
            clientName: 'Admin Test Client',
            assignedProviderId: providerId,
            assignedProviderName: 'Admin Test Provider',
            category: {
              id: categoryId,
              nameAr: 'فئة اختبار',
              nameEn: 'Admin test',
              slug: categorySlug,
              iconName: 'test',
              isActive: true,
            },
            description: 'Admin test request',
            city,
            area: 'Test area',
            maxPrice: 123.45,
            timingType: 'asap',
            status: 'assigned',
            isExpired: false,
            offersCount: 2,
            createdAt: later.toISOString(),
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      });
      const open = await postsService.listPostsForAdmin({
        status: 'open',
        city,
        categoryId,
        page: 1,
        limit: 20,
      });
      expect(open.total).toBe(3);
      expect(open.data.find(({ id }) => id === postIds.expired)).toMatchObject({
        assignedProviderId: null,
        assignedProviderName: null,
        isExpired: true,
        offersCount: 1,
      });
      expect(
        open.data.find(({ id }) => id === postIds.scheduled),
      ).toMatchObject({
        isExpired: false,
        offersCount: 0,
      });
    });

    it('counts open, active, completed, and cancelled posts by status', async () => {
      expect(await postsService.getPostOverviewCounts()).toEqual({
        openPostsCount: (baseline.open ?? 0) + 3,
        activePostsCount:
          (baseline.assigned ?? 0) +
          (baseline.on_the_way ?? 0) +
          (baseline.in_progress ?? 0) +
          3,
        completedPostsCount: (baseline.completed ?? 0) + 1,
        cancelledPostsCount: (baseline.cancelled ?? 0) + 1,
      });
    });
  });

  it('enforces complete coordinate pairs for direct database writers', async () => {
    const db = app.get(DataSource);
    const clientId = randomUUID();
    const categoryId = randomUUID();
    const postId = randomUUID();
    try {
      await db.query(
        `INSERT INTO users (id, full_name, email, phone, password_hash, role, city)
         VALUES ($1, $2, $3, $4, $5, 'client', $6)`,
        [
          clientId,
          'Coordinate Constraint Client',
          `${clientId}@example.test`,
          `+966${Date.now().toString().slice(-9)}`,
          'test-password-hash',
          'Riyadh',
        ],
      );
      await db.query(
        `INSERT INTO service_categories (id, name_ar, name_en, slug, icon_name)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          categoryId,
          'اختبار',
          'Coordinate test',
          `coordinate-${categoryId}`,
          'test',
        ],
      );
      await db.query(
        `INSERT INTO job_posts
          (id, client_id, category_id, description, city, area, max_price, timing_type, scheduled_at, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'scheduled', NOW(), $8, $9)`,
        [
          postId,
          clientId,
          categoryId,
          'A direct database coordinate constraint test',
          'Riyadh',
          'Test Area',
          10,
          24.7,
          46.7,
        ],
      );
      await expect(
        db.query('UPDATE job_posts SET latitude = NULL WHERE id = $1', [
          postId,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        db.query(
          'UPDATE job_posts SET latitude = 90, longitude = 180 WHERE id = $1',
          [postId],
        ),
      ).resolves.toBeDefined();
    } finally {
      await db.query('DELETE FROM job_posts WHERE id = $1', [postId]);
      await db.query('DELETE FROM service_categories WHERE id = $1', [
        categoryId,
      ]);
      await db.query('DELETE FROM users WHERE id = $1', [clientId]);
    }
  });

  it('documents BE-2 post requests and responses in Swagger', () => {
    const config = new DocumentBuilder()
      .setTitle('Test')
      .setVersion('1.0')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    expect(document.paths['/v1/posts']?.post).toMatchObject({
      operationId: 'createPost',
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/CreatePostRequest' },
          },
        },
      },
      responses: {
        '201': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PostResponse' },
            },
          },
        },
      },
    });
    expect(document.paths['/v1/posts']?.get?.operationId).toBe('listOpenPosts');
    expect(document.paths['/v1/posts/mine']?.get?.operationId).toBe(
      'listMyPosts',
    );
    expect(document.paths['/v1/posts/{id}/depart']?.post?.operationId).toBe(
      'departForPost',
    );
    expect(document.components?.schemas?.CreatePostRequest).toMatchObject({
      required: expect.arrayContaining([
        'categoryId',
        'description',
        'city',
        'area',
        'maxPrice',
        'timingType',
      ]),
      properties: expect.objectContaining({
        latitude: expect.any(Object),
        longitude: expect.any(Object),
      }),
    });
    expect(document.components?.schemas?.PostResponse).toMatchObject({
      properties: expect.objectContaining({
        id: expect.any(Object),
        category: expect.any(Object),
        status: expect.any(Object),
      }),
    });
  });

  it('GET /v1/health/live returns 200 ok', async () => {
    await request(app.getHttpServer())
      .get('/v1/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });
});
