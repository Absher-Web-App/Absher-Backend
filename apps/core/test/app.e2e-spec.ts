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
import { configureApp, REDIS } from '@absher/common';
import type { Redis } from 'ioredis';
import { AppModule } from '../src/app.module.js';
import { ServiceCategory } from '../src/categories/entities/service-category.entity.js';
import { JobPost } from '../src/posts/entities/job-post.entity.js';
import { Offer } from '../src/offers/entities/offer.entity.js';
import { PostsService } from '../src/posts/posts.service.js';

describe('Core App (e2e)', () => {
  let app: INestApplication<Server>;
  let uploadDir: string;

  const notificationsQueue = () =>
    app.get<Queue<NotificationJob>>(getQueueToken(NOTIFICATIONS_QUEUE), {
      strict: false,
    });

  /**
   * Returns and removes the queued notifications that match. Core has no
   * worker, so removing them keeps the notifications E2E suite, which does
   * run a worker on the same Redis, from processing them later.
   */
  const takeNotifications = async (
    match: (job: NotificationJob) => boolean,
  ): Promise<NotificationJob[]> => {
    const jobs = await notificationsQueue().getJobs([
      'waiting',
      'delayed',
      'prioritized',
    ]);
    const taken = jobs.filter((job) => job && match(job.data));
    await Promise.all(taken.map((job) => job.remove()));
    return taken.map((job) => job.data);
  };

  const registerAndVerify = async (
    role: 'client' | 'provider',
    payload: {
      fullName: string;
      email: string;
      phone: string;
      city: string;
      password: string;
      bio?: string;
    },
  ) => {
    const http = request(app.getHttpServer());
    await http.post(`/v1/auth/register/${role}`).send(payload).expect(202);
    const [otpJob] = await takeNotifications(
      (job) =>
        job.type === 'auth.email_verification' &&
        job.recipientEmail === payload.email.trim().toLowerCase(),
    );
    expect(otpJob?.verificationCode).toMatch(/^\d{6}$/);
    return http
      .post('/v1/auth/register/verify')
      .send({ email: payload.email, code: otpJob.verificationCode })
      .expect(201);
  };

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
      'TRUNCATE users, service_categories RESTART IDENTITY CASCADE',
    );
    const redis = app.get<Redis>(REDIS);
    let cursor = '0';
    do {
      const [nextCursor, keys] = await redis.scan(
        cursor,
        'MATCH',
        'throttle:*',
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== '0');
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
      city: 'Damascus',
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
      const initiated = await http
        .post('/v1/auth/register/provider')
        .send(registration)
        .expect(202);
      expect(initiated.headers['set-cookie']).toBeUndefined();
      expect(initiated.body).toMatchObject({
        email,
        expiresInSeconds: 600,
        resendCooldownSeconds: 60,
      });
      expect(await db.getRepository(User).findOneBy({ email })).toBeNull();

      const [otpJob] = await takeNotifications(
        (job) =>
          job.type === 'auth.email_verification' &&
          job.recipientEmail === email,
      );
      expect(otpJob?.verificationCode).toMatch(/^\d{6}$/);
      const wrongCode =
        otpJob.verificationCode === '000000' ? '999999' : '000000';
      await http
        .post('/v1/auth/register/verify')
        .send({ email, code: wrongCode })
        .expect(401);

      const created = await http
        .post('/v1/auth/register/verify')
        .send({ email, code: otpJob.verificationCode })
        .expect(201);
      expect(created.body.user).toMatchObject({ email, role: 'provider' });
      expect(created.body.user).not.toHaveProperty('passwordHash');
      expect(created.body).not.toHaveProperty('refreshToken');
      expect(
        await db
          .getRepository(ProviderProfile)
          .findOneBy({ userId: created.body.user.id }),
      ).toMatchObject({ verificationStatus: 'unverified', bio: 'Test bio' });

      // OTP is single-use and cannot be replayed
      await http
        .post('/v1/auth/register/verify')
        .send({ email, code: otpJob.verificationCode })
        .expect(401);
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
      expect(previousKey).toEqual(expect.any(String));
      const pending = await providers.listVerifications({
        status: 'pending',
        sort: 'oldest',
        page: 1,
        limit: 50,
      });
      expect(pending.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId,
            verificationStatus: 'pending',
            submissionId: expect.any(String),
            submittedAt: expect.any(String),
          }),
        ]),
      );
      const firstSubmissionId = pending.data.find(
        (entry) => entry.userId === userId,
      )!.submissionId!;
      expect(
        await providers.countPendingVerifications(),
      ).toBeGreaterThanOrEqual(1);
      expect(
        await providers.setVerificationResult(
          userId,
          'rejected',
          'Retake the photo',
          firstSubmissionId,
        ),
      ).toMatchObject({
        verificationStatus: 'rejected',
        verificationRejectionReason: 'Retake the photo',
        submissionId: firstSubmissionId,
      });
      expect(
        await takeNotifications(
          (job) =>
            job.recipientUserId === userId &&
            job.type === 'provider.verification_updated',
        ),
      ).toEqual([
        expect.objectContaining({
          recipientEmail: email,
          verificationStatus: 'rejected',
          rejectionReason: 'Retake the photo',
        }),
      ]);
      const resubmitted = await submit()
        .attach('file', png, 'id.png')
        .expect(200);
      expect(resubmitted.body).toMatchObject({
        verificationStatus: 'pending',
        verificationRejectionReason: null,
      });
      const replacementKey = await providers.getVerificationDocumentKey(userId);
      expect(replacementKey).not.toBe(previousKey);
      const pendingAfterResubmit = await providers.listVerifications({
        status: 'pending',
        page: 1,
        limit: 50,
      });
      const secondSubmissionId = pendingAfterResubmit.data.find(
        (entry) => entry.userId === userId,
      )!.submissionId!;
      expect(secondSubmissionId).not.toBe(firstSubmissionId);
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
        'submissionId',
        'submittedAt',
        'verificationRejectionReason',
        'phone',
      ])
        expect(publicProfile.body).not.toHaveProperty(key);
      expect(
        await providers.setVerificationResult(
          userId,
          'verified',
          undefined,
          secondSubmissionId,
        ),
      ).toMatchObject({
        verificationStatus: 'verified',
        verificationRejectionReason: null,
        submissionId: secondSubmissionId,
      });
      expect(
        await takeNotifications(
          (job) =>
            job.recipientUserId === userId &&
            job.type === 'provider.verification_updated',
        ),
      ).toEqual([expect.objectContaining({ verificationStatus: 'verified' })]);
      await submit().attach('file', png, 'id.png').expect(409);
    } finally {
      const user = await db.getRepository(User).findOneBy({ email });
      if (user) {
        await db.getRepository(ProviderProfile).delete({ userId: user.id });
        await db.getRepository(User).delete(user.id);
      }
    }
  });

  it('enforces BE-01 immutable submission versioning, stale guards, concurrent review protection, queue ordering, and bidding unblock', async () => {
    const http = request(app.getHttpServer());
    const db = app.get(DataSource);
    const jwt = app.get(JwtService);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBXsAAAAASUVORK5CYII=',
      'base64',
    );

    const admin = await db.getRepository(User).save({
      fullName: 'Audit Admin',
      email: `${randomUUID()}@example.com`,
      phone: randomUUID().slice(0, 18),
      passwordHash: 'unused-hash',
      role: 'admin',
      city: 'Damascus',
    });
    const adminToken = jwt.sign({
      sub: admin.id,
      email: admin.email,
      role: 'admin',
    });

    const registerProvider = async (name: string) => {
      const reg = await registerAndVerify('provider', {
        fullName: name,
        email: `${randomUUID()}@example.com`,
        phone: randomUUID().slice(0, 18),
        city: 'Damascus',
        password: 'StrongTestPass123!',
        bio: `${name} bio`,
      });
      return {
        id: reg.body.user.id as string,
        token: reg.body.accessToken as string,
      };
    };

    const provider1 = await registerProvider('First Provider');
    const provider2 = await registerProvider('Second Provider');

    await http
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${provider1.token}`)
      .attach('file', png, 'id-a.png')
      .expect(200);

    await new Promise((resolve) => setTimeout(resolve, 10));

    await http
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${provider2.token}`)
      .attach('file', png, 'id-p2.png')
      .expect(200);

    // Unrelated bio update must NOT shift queue order (ordered by submittedAt, not updatedAt).
    await http
      .patch('/v1/providers/me')
      .set('Authorization', `Bearer ${provider1.token}`)
      .send({ bio: 'Updated bio after upload' })
      .expect(200);

    const oldestQueue = await http
      .get('/v1/admin/verifications?status=pending&sort=oldest')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(
      oldestQueue.body.data.map((i: { userId: string }) => i.userId),
    ).toEqual([provider1.id, provider2.id]);
    const itemA = oldestQueue.body.data[0] as {
      submissionId: string;
      submittedAt: string;
    };
    expect(itemA.submissionId).toEqual(expect.any(String));
    expect(itemA.submittedAt).toEqual(expect.any(String));

    const newestQueue = await http
      .get('/v1/admin/verifications?status=pending&sort=newest')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(
      newestQueue.body.data.map((i: { userId: string }) => i.userId),
    ).toEqual([provider2.id, provider1.id]);

    // Preview version A succeeds.
    await http
      .get(
        `/v1/admin/verifications/${provider1.id}/document?submissionId=${itemA.submissionId}`,
      )
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // Provider 1 replaces document A with B before Admin decides.
    await http
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${provider1.token}`)
      .attach('file', png, 'id-b.png')
      .expect(200);

    const refreshedQueue = await http
      .get('/v1/admin/verifications?status=pending&sort=oldest')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const itemB = refreshedQueue.body.data.find(
      (i: { userId: string }) => i.userId === provider1.id,
    ) as { submissionId: string; submittedAt: string };
    expect(itemB.submissionId).not.toBe(itemA.submissionId);

    // Stale preview and stale decision for A must both fail with 409 without mutating state or queuing notifications.
    const stalePreview = await http
      .get(
        `/v1/admin/verifications/${provider1.id}/document?submissionId=${itemA.submissionId}`,
      )
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(409);
    expect(stalePreview.body.error.code).toBe('VERIFICATION_DOCUMENT_STALE');

    const staleDecision = await http
      .patch(`/v1/admin/verifications/${provider1.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ submissionId: itemA.submissionId, status: 'verified' })
      .expect(409);
    expect(staleDecision.body.error.code).toBe('VERIFICATION_DOCUMENT_STALE');
    expect(
      await takeNotifications(
        (job) =>
          job.recipientUserId === provider1.id &&
          job.type === 'provider.verification_updated',
      ),
    ).toEqual([]);

    // Reject B, verify repeat review on B returns 409 VERIFICATION_NOT_PENDING.
    const rejected = await http
      .patch(`/v1/admin/verifications/${provider1.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        submissionId: itemB.submissionId,
        status: 'rejected',
        reason: 'Blurry ID photo',
      })
      .expect(200);
    expect(rejected.body).toMatchObject({
      submissionId: itemB.submissionId,
      verificationStatus: 'rejected',
      verificationRejectionReason: 'Blurry ID photo',
    });
    expect(
      await takeNotifications(
        (job) =>
          job.recipientUserId === provider1.id &&
          job.type === 'provider.verification_updated',
      ),
    ).toHaveLength(1);

    const repeatDecision = await http
      .patch(`/v1/admin/verifications/${provider1.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ submissionId: itemB.submissionId, status: 'verified' })
      .expect(409);
    expect(repeatDecision.body.error.code).toBe('VERIFICATION_NOT_PENDING');

    // Provider 1 re-uploads C; two Admins race to approve C -> exactly one 200 and one 409.
    await http
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${provider1.token}`)
      .attach('file', png, 'id-c.png')
      .expect(200);

    const queueC = await http
      .get('/v1/admin/verifications?status=pending&sort=newest')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const itemC = queueC.body.data.find(
      (i: { userId: string }) => i.userId === provider1.id,
    ) as { submissionId: string };
    expect(itemC.submissionId).not.toBe(itemB.submissionId);

    const [race1, race2] = await Promise.all([
      http
        .patch(`/v1/admin/verifications/${provider1.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ submissionId: itemC.submissionId, status: 'verified' }),
      http
        .patch(`/v1/admin/verifications/${provider1.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ submissionId: itemC.submissionId, status: 'verified' }),
    ]);
    expect([race1.status, race2.status].sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);
    expect(
      await takeNotifications(
        (job) =>
          job.recipientUserId === provider1.id &&
          job.type === 'provider.verification_updated',
      ),
    ).toHaveLength(1);

    // Newly verified provider can now bid on an open job post.
    const category = await db.getRepository(ServiceCategory).save({
      nameAr: 'توصيل',
      nameEn: 'Delivery',
      slug: `delivery-${randomUUID().slice(0, 8)}`,
      iconName: 'package',
      isActive: true,
    });
    const clientReg = await registerAndVerify('client', {
      fullName: 'Audit Client',
      email: `${randomUUID()}@example.com`,
      phone: randomUUID().slice(0, 18),
      city: 'Damascus',
      password: 'StrongTestPass123!',
    });
    const postRes = await http
      .post('/v1/posts')
      .set('Authorization', `Bearer ${clientReg.body.accessToken}`)
      .send({
        categoryId: category.id,
        description: 'Deliver package across Damascus safely',
        city: 'Damascus',
        area: 'Mazzeh',
        maxPrice: 100,
        timingType: 'asap',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      })
      .expect(201);

    // Unverified/pending provider 2 is still blocked from bidding (403); verified provider 1 succeeds (201).
    await http
      .post(`/v1/posts/${postRes.body.id}/offers`)
      .set('Authorization', `Bearer ${provider2.token}`)
      .send({ offeredPrice: 80 })
      .expect(403);
    await http
      .post(`/v1/posts/${postRes.body.id}/offers`)
      .set('Authorization', `Bearer ${provider1.token}`)
      .send({ offeredPrice: 80 })
      .expect(201);
  });

  it('rejects a supplied role and passwords over 72 UTF-8 bytes', async () => {
    const http = request(app.getHttpServer());
    const body = {
      fullName: 'Test Client',
      email: `${randomUUID()}@example.com`,
      phone: randomUUID().slice(0, 18),
      city: 'Damascus',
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
      const result = await registerAndVerify(role, {
        fullName: 'Test User',
        city,
        email: `${randomUUID()}@example.com`,
        phone: randomUUID().slice(0, 18),
        password: 'StrongTestPassword123!',
      });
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
      const [departed] = await takeNotifications((job) => job.postId === id);
      expect(departed).toMatchObject({
        type: 'provider.departed',
        recipientUserId: client.id,
        recipientEmail: client.email,
        categoryName: 'Test',
      });
      expect(departed.eventId).toEqual(expect.any(String));

      // A queue outage is logged but must not undo or fail the departure.
      const queueOutage = vi
        .spyOn(
          Reflect.get(app.get(PostsService), 'notificationsQueue') as Queue,
          'add',
        )
        .mockRejectedValue(new Error('Simulated Redis outage'));
      try {
        await posts.update(second.body.id, {
          assignedProviderId: provider.id,
          status: 'assigned',
          assignedAt: new Date(),
        });
        await http
          .post(`/v1/posts/${second.body.id}/depart`)
          .set('Authorization', provider.bearer)
          .expect(200);
        expect(queueOutage).toHaveBeenCalledTimes(1);
        expect(await posts.findOneBy({ id: second.body.id })).toMatchObject({
          status: 'on_the_way',
        });
      } finally {
        queueOutage.mockRestore();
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

  it('handles idempotent POST /v1/posts replay, concurrent retries, payload conflicts, and client scoping', async () => {
    const db = app.get(DataSource);
    const http = request(app.getHttpServer());
    const users = db.getRepository(User);
    const posts = db.getRepository(JobPost);
    const categories = db.getRepository(ServiceCategory);

    const passwordHash = 'unused-test-hash';
    const [clientA, clientB, provider] = await Promise.all([
      users.save({
        fullName: 'Client A',
        email: `client-a-${randomUUID()}@example.com`,
        phone: randomUUID().slice(0, 18),
        city: 'Damascus',
        role: 'client',
        passwordHash,
      }),
      users.save({
        fullName: 'Client B',
        email: `client-b-${randomUUID()}@example.com`,
        phone: randomUUID().slice(0, 18),
        city: 'Damascus',
        role: 'client',
        passwordHash,
      }),
      users.save({
        fullName: 'Provider Viewer',
        email: `provider-v-${randomUUID()}@example.com`,
        phone: randomUUID().slice(0, 18),
        city: 'Damascus',
        role: 'provider',
        passwordHash,
      }),
    ]);

    const category = await categories.save({
      nameAr: 'اختبار',
      nameEn: 'Idempotency Test',
      slug: `idempotency-${randomUUID().slice(0, 8)}`,
      iconName: 'wrench',
    });

    const jwt = new JwtService({ secret: process.env.JWT_SECRET });
    const bearerFor = (u: User) =>
      `Bearer ${jwt.sign({ sub: u.id, email: u.email, role: u.role })}`;
    const bearerA = bearerFor(clientA);
    const bearerB = bearerFor(clientB);
    const bearerProvider = bearerFor(provider);

    const sharedKey = randomUUID();
    const basePayload = {
      categoryId: category.id,
      description: `Synthetic publish marker ${randomUUID()}`,
      city: `City-${randomUUID().slice(0, 8)}`,
      area: 'Mazzeh',
      maxPrice: 150,
      timingType: 'asap' as const,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    };

    // 1. CORS preflight allows Idempotency-Key header
    const preflight = await http
      .options('/v1/posts')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'authorization,content-type,idempotency-key',
      )
      .expect(204);
    expect(
      String(preflight.headers['access-control-allow-headers']).toLowerCase(),
    ).toContain('idempotency-key');

    // 2. Invalid Idempotency-Key header fails with 400 VALIDATION_FAILED
    for (const invalidKey of ['', '   ', 'x'.repeat(256)]) {
      const invalidRes = await http
        .post('/v1/posts')
        .set('Authorization', bearerA)
        .set('Idempotency-Key', invalidKey)
        .send(basePayload)
        .expect(400);
      expect(invalidRes.body.error.code).toBe('VALIDATION_FAILED');
    }

    // 3. Lost-response retry resolves to the exact same post (201 then 200)
    const first = await http
      .post('/v1/posts')
      .set('Authorization', bearerA)
      .set('Idempotency-Key', sharedKey)
      .send(basePayload)
      .expect(201);
    expect(first.headers.location).toBe(`/v1/posts/${first.body.id}`);

    const replay = await http
      .post('/v1/posts')
      .set('Authorization', bearerA)
      .set('Idempotency-Key', sharedKey)
      .send(basePayload)
      .expect(200);
    expect(replay.headers.location).toBe(`/v1/posts/${first.body.id}`);
    expect(replay.body.id).toBe(first.body.id);

    expect(
      await posts.count({ where: { description: basePayload.description } }),
    ).toBe(1);

    const feed = await http
      .get('/v1/posts')
      .set('Authorization', bearerProvider)
      .query({ city: basePayload.city })
      .expect(200);
    expect(feed.body.data).toHaveLength(1);
    expect(feed.body.data[0].id).toBe(first.body.id);

    // 4. Payload mismatch with reused key fails with 409 Conflict
    const conflict = await http
      .post('/v1/posts')
      .set('Authorization', bearerA)
      .set('Idempotency-Key', sharedKey)
      .send({ ...basePayload, maxPrice: 200 })
      .expect(409);
    expect(conflict.body.error.code).toBe('CONFLICT');
    expect(
      await posts.count({ where: { description: basePayload.description } }),
    ).toBe(1);

    // 5. Same key scoped to a different client creates a distinct post
    const otherClientPost = await http
      .post('/v1/posts')
      .set('Authorization', bearerB)
      .set('Idempotency-Key', sharedKey)
      .send(basePayload)
      .expect(201);
    expect(otherClientPost.body.id).not.toBe(first.body.id);

    // 6. Intentional second publication by same client with a new key creates a second post
    const intentionalSecond = await http
      .post('/v1/posts')
      .set('Authorization', bearerA)
      .set('Idempotency-Key', randomUUID())
      .send(basePayload)
      .expect(201);
    expect(intentionalSecond.body.id).not.toBe(first.body.id);

    // 7. Concurrent retries converge to exactly 1 row and 1 post ID
    const concurrentKey = randomUUID();
    const concurrentPayload = {
      ...basePayload,
      description: `Concurrent marker ${randomUUID()}`,
    };
    const concurrentResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        http
          .post('/v1/posts')
          .set('Authorization', bearerA)
          .set('Idempotency-Key', concurrentKey)
          .send(concurrentPayload),
      ),
    );
    const statuses = concurrentResponses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 201]);
    const concurrentIds = new Set(
      concurrentResponses.map((r) => r.body.id as string),
    );
    expect(concurrentIds.size).toBe(1);
    expect(
      await posts.count({
        where: { description: concurrentPayload.description },
      }),
    ).toBe(1);

    // 8. Slow retry after expiry & category deactivation still replays 200
    const slowKey = randomUUID();
    const shortPayload = {
      ...basePayload,
      description: `Short expiry marker ${randomUUID()}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const shortCreated = await http
      .post('/v1/posts')
      .set('Authorization', bearerA)
      .set('Idempotency-Key', slowKey)
      .send(shortPayload)
      .expect(201);

    await posts.update(shortCreated.body.id, {
      expiresAt: new Date(Date.now() - 1000),
    });
    await categories.update(category.id, { isActive: false });

    const slowReplay = await http
      .post('/v1/posts')
      .set('Authorization', bearerA)
      .set('Idempotency-Key', slowKey)
      .send(shortPayload)
      .expect(200);
    expect(slowReplay.body.id).toBe(shortCreated.body.id);
    expect(slowReplay.body.isExpired).toBe(true);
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
          city: 'Damascus',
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
        city: 'Damascus',
        area: 'Test area',
        maxPrice: '50.00',
        timingType: 'asap',
        expiresAt: new Date(Date.now() + 3600_000),
        status: 'open',
      });
      return { id, client, provider, category };
    };

    it('reopens or cancels posts under Option B using database time', async () => {
      const db = app.get(DataSource);
      const postsService = app.get(PostsService);
      const repo = db.getRepository(JobPost);
      const reopen = (id: string, newExpiresAt?: Date) =>
        db.transaction((manager) =>
          postsService.reopen(manager, id, newExpiresAt),
        );
      const assign = async (
        changes: Partial<JobPost>,
        status: 'assigned' | 'on_the_way' = 'assigned',
      ) => {
        const { id, provider } = await createPost();
        await repo.update(id, {
          status,
          assignedProviderId: provider.id,
          assignedAt: new Date(),
          ...(status === 'on_the_way' ? { departedAt: new Date() } : {}),
          ...changes,
        });
        return id;
      };
      const unassigned = {
        assignedProviderId: null,
        assignedAt: null,
        departedAt: null,
        startedAt: null,
      };
      const past = new Date(Date.now() - 60_000);
      const future = new Date(Date.now() + 3600_000);

      const active = await assign({}, 'on_the_way');
      expect(await reopen(active)).toMatchObject({
        status: 'open',
        cancelledAt: null,
        ...unassigned,
      });

      const expired = await assign({ expiresAt: past });
      const cancelled = await reopen(expired);
      expect(cancelled).toMatchObject({ status: 'cancelled', ...unassigned });
      expect(cancelled.cancelledAt).toBeInstanceOf(Date);

      const extended = await assign({ expiresAt: past }, 'on_the_way');
      const renewed = await reopen(extended, future);
      expect(renewed).toMatchObject({
        status: 'open',
        cancelledAt: null,
        ...unassigned,
      });
      expect(renewed.expiresAt?.getTime()).toBe(future.getTime());

      const scheduled = await assign({
        timingType: 'scheduled',
        expiresAt: null,
        scheduledAt: future,
      });
      await expect(reopen(scheduled, future)).rejects.toMatchObject({
        status: 409,
      });
      expect(await reopen(scheduled)).toMatchObject({ status: 'open' });

      const { id: open } = await createPost();
      await expect(reopen(open)).rejects.toMatchObject({ status: 409 });
      await expect(reopen(randomUUID())).rejects.toMatchObject({
        status: 404,
      });
      await expect(reopen(active, past)).rejects.toMatchObject({
        status: 400,
      });
    });

    it('counts offers when the post ID in the URL is uppercase', async () => {
      const db = app.get(DataSource);
      const http = request(app.getHttpServer());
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
      expect(await takeNotifications((job) => job.postId === id)).toEqual([
        expect.objectContaining({ type: 'provider.departed', postId: id }),
      ]);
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
          city: 'Damascus',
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
        const result = await browse(`city=Damascus&${query}`).expect(200);
        expect(result.body.data).toEqual([expect.objectContaining({ id })]);
      }
      const filtered = await browse('city=Damascus&maxPrice=0').expect(200);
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
          `+963${Date.now().toString().slice(-9)}`,
          'test-password-hash',
          'Damascus',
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
          'Damascus',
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
      parameters: expect.arrayContaining([
        expect.objectContaining({
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
        }),
      ]),
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/CreatePostRequest' },
          },
        },
      },
      responses: {
        '200': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PostResponse' },
            },
          },
        },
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
