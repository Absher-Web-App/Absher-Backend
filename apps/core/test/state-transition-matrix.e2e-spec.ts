import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp, REDIS } from '@absher/common';
import {
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  PAYMENT_SETTLEMENTS_QUEUE,
  type PostStatus,
  type SettlePaymentJob,
} from '@absher/contracts';
import { Payment } from '../../payments/src/entities/payment.entity.js';
import { PaymentsModule } from '../../payments/src/payments.module.js';
import { AppModule } from '../src/app.module.js';
import { ServiceCategory } from '../src/categories/entities/service-category.entity.js';
import { uploadConfig } from '../src/config/upload.config.js';
import { Offer } from '../src/offers/entities/offer.entity.js';
import { offersPaymentsConfig } from '../src/offers/offers-payments.config.js';
import { JobPost } from '../src/posts/entities/job-post.entity.js';
import { ProvidersService } from '../src/providers/providers.service.js';

const TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBXsAAAAASUVORK5CYII=',
  'base64',
);

type MatrixAction =
  | 'createOffer'
  | 'declineOffer'
  | 'acceptOffer'
  | 'cancelOpenPost'
  | 'depart'
  | 'start'
  | 'cancelAndReopen'
  | 'complete';

describe('Post State-Transition Matrix (e2e)', () => {
  let coreApp: INestApplication<Server>;
  let paymentsApp: INestApplication<Server>;
  let coreDb: DataSource;
  let paymentsDb: DataSource;
  let redis: Redis;
  let uploadDir: string;

  let userSeq = 0;
  let categorySeq = 0;

  const coreHttp = () => request(coreApp.getHttpServer());

  const notificationsQueue = () =>
    coreApp.get<Queue<NotificationJob>>(getQueueToken(NOTIFICATIONS_QUEUE), {
      strict: false,
    });

  const settlementsQueue = () =>
    coreApp.get<Queue<SettlePaymentJob>>(
      getQueueToken(PAYMENT_SETTLEMENTS_QUEUE),
      { strict: false },
    );

  const clearThrottleKeys = async (): Promise<void> => {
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
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== '0');
  };

  const drainQueue = async <T>(queue: Queue<T>): Promise<void> => {
    const jobs = await queue.getJobs([
      'waiting',
      'delayed',
      'prioritized',
      'completed',
      'failed',
    ]);
    await Promise.all(jobs.map((job) => job?.remove().catch(() => undefined)));
  };

  const registerViaOtp = async (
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
    await coreHttp()
      .post(`/v1/auth/register/${role}`)
      .send(payload)
      .expect(202);
    const jobs = await notificationsQueue().getJobs([
      'waiting',
      'delayed',
      'prioritized',
    ]);
    const matched = jobs.filter(
      (job) =>
        job?.data.type === 'auth.email_verification' &&
        job.data.recipientEmail === payload.email.trim().toLowerCase(),
    );
    await Promise.all(matched.map((job) => job.remove()));
    const code = matched[0]?.data.verificationCode;
    expect(code).toMatch(/^\d{6}$/);
    return coreHttp()
      .post('/v1/auth/register/verify')
      .send({ email: payload.email, code })
      .expect(201);
  };

  const registerClient = async () => {
    userSeq += 1;
    const res = await registerViaOtp('client', {
      fullName: `Matrix Client ${userSeq}`,
      email: `matrix-client-${userSeq}@absher-e2e.test`,
      phone: `+96391${String(1000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
    });

    return {
      id: res.body.user.id as string,
      token: res.body.accessToken as string,
    };
  };

  const registerVerifiedProvider = async () => {
    userSeq += 1;
    const res = await registerViaOtp('provider', {
      fullName: `Matrix Provider ${userSeq}`,
      email: `matrix-provider-${userSeq}@absher-e2e.test`,
      phone: `+96392${String(1000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
      bio: 'Matrix test provider',
    });

    const token = res.body.accessToken as string;
    const id = res.body.user.id as string;

    await coreHttp()
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', TEST_PNG, 'id.png')
      .expect(200);

    await coreApp.get(ProvidersService).setVerificationResult(id, 'verified');
    return { id, token };
  };

  const seedCategory = async (): Promise<string> => {
    categorySeq += 1;
    const repo = coreDb.getRepository(ServiceCategory);
    const saved = await repo.save(
      repo.create({
        nameAr: `تصنيف ${categorySeq}`,
        nameEn: `Matrix Category ${categorySeq}`,
        slug: `matrix-cat-${categorySeq}`,
        iconName: 'wrench',
        isActive: true,
      }),
    );
    return saved.id;
  };

  const setupPostInState = async (
    targetStatus: PostStatus,
  ): Promise<{
    postId: string;
    offerId: string;
    clientToken: string;
    assignedProviderToken: string;
    otherProviderToken: string;
  }> => {
    const client = await registerClient();
    const provider = await registerVerifiedProvider();
    const otherProvider = await registerVerifiedProvider();
    const categoryId = await seedCategory();

    const postRes = await coreHttp()
      .post('/v1/posts')
      .set('Authorization', `Bearer ${client.token}`)
      .send({
        categoryId,
        description: `Matrix state test post targeting ${targetStatus}`,
        city: 'Damascus',
        area: 'Mazzeh',
        maxPrice: 150,
        timingType: 'asap',
        expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
      })
      .expect(201);
    const postId = postRes.body.id as string;

    const offerRes = await coreHttp()
      .post(`/v1/posts/${postId}/offers`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ offeredPrice: 100 })
      .expect(201);
    const offerId = offerRes.body.id as string;

    if (targetStatus === 'cancelled') {
      await coreHttp()
        .post(`/v1/posts/${postId}/cancel`)
        .set('Authorization', `Bearer ${client.token}`)
        .expect(200);
    } else if (targetStatus !== 'open') {
      await coreHttp()
        .post(`/v1/posts/${postId}/offers/${offerId}/accept`)
        .set('Authorization', `Bearer ${client.token}`)
        .expect(200);

      if (
        targetStatus === 'on_the_way' ||
        targetStatus === 'in_progress' ||
        targetStatus === 'completed'
      ) {
        await coreHttp()
          .post(`/v1/posts/${postId}/depart`)
          .set('Authorization', `Bearer ${provider.token}`)
          .expect(200);
      }

      if (targetStatus === 'in_progress' || targetStatus === 'completed') {
        await coreHttp()
          .post(`/v1/posts/${postId}/start`)
          .set('Authorization', `Bearer ${provider.token}`)
          .expect(200);
      }

      if (targetStatus === 'completed') {
        await coreHttp()
          .post(`/v1/posts/${postId}/complete`)
          .set('Authorization', `Bearer ${client.token}`)
          .send({ rating: 5 })
          .expect(200);
      }
    }

    return {
      postId,
      offerId,
      clientToken: client.token,
      assignedProviderToken: provider.token,
      otherProviderToken: otherProvider.token,
    };
  };

  const invokeAction = (
    action: MatrixAction,
    ctx: Awaited<ReturnType<typeof setupPostInState>>,
  ) => {
    switch (action) {
      case 'createOffer':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/offers`)
          .set('Authorization', `Bearer ${ctx.otherProviderToken}`)
          .send({ offeredPrice: 95 });
      case 'declineOffer':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/offers/${ctx.offerId}/decline`)
          .set('Authorization', `Bearer ${ctx.clientToken}`);
      case 'acceptOffer':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/offers/${ctx.offerId}/accept`)
          .set('Authorization', `Bearer ${ctx.clientToken}`);
      case 'cancelOpenPost':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/cancel`)
          .set('Authorization', `Bearer ${ctx.clientToken}`);
      case 'depart':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/depart`)
          .set('Authorization', `Bearer ${ctx.assignedProviderToken}`);
      case 'start':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/start`)
          .set('Authorization', `Bearer ${ctx.assignedProviderToken}`);
      case 'cancelAndReopen':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/cancel-and-reopen`)
          .set('Authorization', `Bearer ${ctx.clientToken}`)
          .send({ reason: 'Matrix negative transition check' });
      case 'complete':
        return coreHttp()
          .post(`/v1/posts/${ctx.postId}/complete`)
          .set('Authorization', `Bearer ${ctx.clientToken}`)
          .send({ rating: 4 });
    }
  };

  beforeAll(async () => {
    const paymentsModule: TestingModule = await Test.createTestingModule({
      imports: [PaymentsModule],
    }).compile();

    paymentsApp = paymentsModule.createNestApplication();
    configureApp(paymentsApp, { excludePrefix: ['internal/payments/hold'] });
    await paymentsApp.init();
    await paymentsApp.listen(0, '127.0.0.1');

    const paymentsPort = (paymentsApp.getHttpServer().address() as AddressInfo)
      .port;
    const paymentsServiceUrl = `http://127.0.0.1:${paymentsPort}`;

    uploadDir = await mkdtemp(join(tmpdir(), 'absher-e2e-matrix-'));
    const coreModule: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(uploadConfig.KEY)
      .useValue({
        verificationDir: uploadDir,
        maxFileSizeBytes: 5 * 1024 * 1024,
      })
      .overrideProvider(offersPaymentsConfig.KEY)
      .useValue({
        paymentsServiceUrl,
        internalApiKey: process.env.INTERNAL_API_KEY ?? '',
      })
      .compile();

    coreApp = coreModule.createNestApplication();
    configureApp(coreApp);
    await coreApp.init();

    coreDb = coreApp.get(DataSource);
    paymentsDb = paymentsApp.get(DataSource);
    redis = coreApp.get<Redis>(REDIS);

    if (
      !new URL((coreDb.options as { url: string }).url).pathname.endsWith(
        '_test',
      )
    ) {
      throw new Error('Refusing to truncate a non-test core database');
    }
    if (
      !new URL((paymentsDb.options as { url: string }).url).pathname.endsWith(
        '_test',
      )
    ) {
      throw new Error('Refusing to truncate a non-test payments database');
    }
  });

  beforeEach(async () => {
    await coreDb.query(
      'TRUNCATE users, service_categories RESTART IDENTITY CASCADE',
    );
    await paymentsDb.query('TRUNCATE TABLE payments RESTART IDENTITY CASCADE');
    await clearThrottleKeys();
    await drainQueue(notificationsQueue());
    await drainQueue(settlementsQueue());
  });

  afterAll(async () => {
    if (coreApp) {
      await drainQueue(notificationsQueue());
      await drainQueue(settlementsQueue());
    }
    if (redis) {
      await clearThrottleKeys();
    }
    await coreApp?.close();
    await paymentsApp?.close();
    if (uploadDir) {
      await rm(uploadDir, { recursive: true, force: true });
    }
  });

  // Complete 6 states × 8 actions matrix:
  // Note: depart/start return 404 (anti-oracle) when assignedProviderId is null (open/cancelled),
  // and 409 when assigned to that provider in any non-matching state.
  const MATRIX: Array<{
    state: PostStatus;
    allowed: Partial<Record<MatrixAction, number>>;
    forbidden: Record<string, number>;
  }> = [
    {
      state: 'open',
      allowed: {
        createOffer: 201,
        declineOffer: 200,
        acceptOffer: 200,
        cancelOpenPost: 200,
      },
      forbidden: {
        depart: 404,
        start: 404,
        cancelAndReopen: 409,
        complete: 409,
      },
    },
    {
      state: 'assigned',
      allowed: {
        depart: 200,
        cancelAndReopen: 200,
      },
      forbidden: {
        createOffer: 409,
        declineOffer: 409,
        acceptOffer: 409,
        cancelOpenPost: 409,
        start: 409,
        complete: 409,
      },
    },
    {
      state: 'on_the_way',
      allowed: {
        start: 200,
        cancelAndReopen: 200,
      },
      forbidden: {
        createOffer: 409,
        declineOffer: 409,
        acceptOffer: 409,
        cancelOpenPost: 409,
        depart: 409,
        complete: 409,
      },
    },
    {
      state: 'in_progress',
      allowed: {
        complete: 200,
      },
      forbidden: {
        createOffer: 409,
        declineOffer: 409,
        acceptOffer: 409,
        cancelOpenPost: 409,
        depart: 409,
        start: 409,
        cancelAndReopen: 409,
      },
    },
    {
      state: 'completed',
      allowed: {},
      forbidden: {
        createOffer: 409,
        declineOffer: 409,
        acceptOffer: 409,
        cancelOpenPost: 409,
        depart: 409,
        start: 409,
        cancelAndReopen: 409,
        complete: 409,
      },
    },
    {
      state: 'cancelled',
      allowed: {},
      forbidden: {
        createOffer: 409,
        declineOffer: 409,
        acceptOffer: 409,
        cancelOpenPost: 409,
        depart: 404,
        start: 404,
        cancelAndReopen: 409,
        complete: 409,
      },
    },
  ];

  for (const row of MATRIX) {
    it(`rejects every forbidden transition when post.status === "${row.state}" without mutating DB state`, async () => {
      const ctx = await setupPostInState(row.state);

      for (const [action, expectedStatus] of Object.entries(row.forbidden)) {
        const res = await invokeAction(action as MatrixAction, ctx);
        expect(
          res.status,
          `Expected (${row.state}, ${action}) -> ${expectedStatus}, got ${res.status}: ${JSON.stringify(res.body)}`,
        ).toBe(expectedStatus);

        // Verify post status did not drift after the rejected transition
        const post = await coreDb
          .getRepository(JobPost)
          .findOneByOrFail({ id: ctx.postId });
        expect(post.status).toBe(row.state);
      }

      // Sanity-check offer & payment integrity on terminal / active states
      const offers = await coreDb
        .getRepository(Offer)
        .findBy({ postId: ctx.postId });
      expect(offers).toHaveLength(1);

      if (row.state === 'open' || row.state === 'cancelled') {
        expect(
          await paymentsDb
            .getRepository(Payment)
            .countBy({ postId: ctx.postId }),
        ).toBe(0);
      }
    });

    for (const [action, expectedStatus] of Object.entries(row.allowed)) {
      it(`permits valid transition (${row.state}, ${action}) -> ${expectedStatus}`, async () => {
        const ctx = await setupPostInState(row.state);
        const res = await invokeAction(action as MatrixAction, ctx);
        expect(
          res.status,
          `Expected (${row.state}, ${action}) -> ${expectedStatus}, got ${res.status}: ${JSON.stringify(res.body)}`,
        ).toBe(expectedStatus);
      });
    }
  }
});
