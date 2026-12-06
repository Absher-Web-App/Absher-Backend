import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Job, type Queue, QueueEvents } from 'bullmq';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp, REDIS } from '@absher/common';
import {
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  PAYMENT_SETTLEMENTS_QUEUE,
  type SettlePaymentJob,
} from '@absher/contracts';
import { AppModule } from '../src/app.module.js';
import { ServiceCategory } from '../src/categories/entities/service-category.entity.js';
import { uploadConfig } from '../src/config/upload.config.js';
import { Offer } from '../src/offers/entities/offer.entity.js';
import { PostCancellation } from '../src/offers/entities/post-cancellation.entity.js';
import { offersPaymentsConfig } from '../src/offers/offers-payments.config.js';
import { JobPost } from '../src/posts/entities/job-post.entity.js';
import { ProvidersService } from '../src/providers/providers.service.js';
import { AdminNote } from '../src/reviews/entities/admin-note.entity.js';
import { Review } from '../src/reviews/entities/review.entity.js';
import { PaymentsModule } from '../../payments/src/payments.module.js';
import { Payment } from '../../payments/src/entities/payment.entity.js';

const TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBXsAAAAASUVORK5CYII=',
  'base64',
);

describe('Offers & Reviews End-to-End (Core + Payments + Postgres + Redis)', () => {
  let coreApp: INestApplication<Server>;
  let paymentsApp: INestApplication<Server>;
  let coreDb: DataSource;
  let paymentsDb: DataSource;
  let redis: Redis;
  let uploadDir: string;
  let settlementEvents: QueueEvents;

  let userSeq = 0;
  let categorySeq = 0;

  const coreHttp = () => request(coreApp.getHttpServer());
  const paymentsHttp = () => request(paymentsApp.getHttpServer());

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

  const takeNotifications = async (
    match: (job: NotificationJob) => boolean,
  ): Promise<NotificationJob[]> => {
    const jobs = await notificationsQueue().getJobs([
      'waiting',
      'delayed',
      'prioritized',
    ]);
    const matched = jobs.filter((job) => job && match(job.data));
    await Promise.all(matched.map((job) => job.remove()));
    return matched.map((job) => job.data);
  };

  const waitForSettlementJob = async (
    offerId: string,
  ): Promise<Job<SettlePaymentJob>> => {
    const jobId = `settle-${offerId}`;
    let job = await settlementsQueue().getJob(jobId);
    for (let i = 0; i < 20 && !job; i++) {
      await new Promise((r) => setTimeout(r, 25));
      job = await settlementsQueue().getJob(jobId);
    }
    if (!job) {
      throw new Error(`Expected settlement job ${jobId} to be queued`);
    }
    await job.waitUntilFinished(settlementEvents, 10_000);
    return job;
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
    const [otpJob] = await takeNotifications(
      (job) =>
        job.type === 'auth.email_verification' &&
        job.recipientEmail === payload.email.trim().toLowerCase(),
    );
    expect(otpJob?.verificationCode).toMatch(/^\d{6}$/);
    return coreHttp()
      .post('/v1/auth/register/verify')
      .send({ email: payload.email, code: otpJob.verificationCode })
      .expect(201);
  };

  const registerClient = async (label = 'Client') => {
    userSeq += 1;
    const res = await registerViaOtp('client', {
      fullName: `${label} ${userSeq}`,
      email: `client-${userSeq}@absher-e2e.test`,
      phone: `+96390${String(1000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
    });

    return {
      user: res.body.user as { id: string; email: string; fullName: string },
      token: res.body.accessToken as string,
    };
  };

  const registerVerifiedProvider = async (label = 'Provider') => {
    userSeq += 1;
    const res = await registerViaOtp('provider', {
      fullName: `${label} ${userSeq}`,
      email: `provider-${userSeq}@absher-e2e.test`,
      phone: `+96395${String(1000000 + userSeq)}`,
      city: 'Damascus',
      password: 'StrongTestPassword123!',
      bio: 'Experienced technician',
    });

    const token = res.body.accessToken as string;
    const providerId = res.body.user.id as string;

    await coreHttp()
      .post('/v1/providers/me/verification')
      .set('Authorization', `Bearer ${token}`)
      .attach('file', TEST_PNG, 'id.png')
      .expect(200);

    await coreApp
      .get(ProvidersService)
      .setVerificationResult(providerId, 'verified');

    return {
      user: res.body.user as { id: string; email: string; fullName: string },
      token,
    };
  };

  const seedCategory = async (): Promise<ServiceCategory> => {
    categorySeq += 1;
    const repo = coreDb.getRepository(ServiceCategory);
    return repo.save(
      repo.create({
        nameAr: `خدمة ${categorySeq}`,
        nameEn: `Service ${categorySeq}`,
        slug: `e2e-service-${categorySeq}`,
        iconName: 'wrench',
        isActive: true,
      }),
    );
  };

  const createAsapPost = async (
    clientToken: string,
    categoryId: string,
    maxPrice = 150,
  ) => {
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const res = await coreHttp()
      .post('/v1/posts')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        categoryId,
        description: 'Need AC maintenance service in Al-Malki apartment',
        city: 'Damascus',
        area: 'Al-Malki',
        exactAddress: 'Building 12, Apt 4',
        latitude: 33.513807,
        longitude: 36.276528,
        maxPrice,
        timingType: 'asap',
        expiresAt,
      })
      .expect(201);

    return res.body as {
      id: string;
      status: string;
      maxPrice: number;
    };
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

    uploadDir = await mkdtemp(join(tmpdir(), 'absher-e2e-offers-'));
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

    settlementEvents = new QueueEvents(PAYMENT_SETTLEMENTS_QUEUE, {
      connection: { url: process.env.REDIS_URL },
    });
    await settlementEvents.waitUntilReady();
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
    await settlementEvents?.close();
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

  it('Client creates a post -> Provider submits an offer -> Client accepts it (and payment is held)', async () => {
    const client = await registerClient('Alice');
    const provider = await registerVerifiedProvider('Bob');
    const category = await seedCategory();

    const post = await createAsapPost(client.token, category.id, 200);
    expect(post.status).toBe('open');

    // Provider sees the open post on the real feed
    const openFeed = await coreHttp()
      .get('/v1/posts')
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    expect(openFeed.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id })]),
    );

    // Provider submits an offer
    const offerRes = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ offeredPrice: 120.5, note: 'Can arrive in 15 mins' })
      .expect(201);

    const offerId: string = offerRes.body.id;
    expect(offerRes.body).toMatchObject({
      postId: post.id,
      offeredPrice: 120.5,
      note: 'Can arrive in 15 mins',
      status: 'pending',
      provider: {
        id: provider.user.id,
        fullName: provider.user.fullName,
        verificationStatus: 'verified',
      },
    });

    // Client views incoming offers on the post
    const listOffersRes = await coreHttp()
      .get(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    expect(listOffersRes.body.total).toBe(1);
    expect(listOffersRes.body.data[0].id).toBe(offerId);

    // Client accepts the offer -> Payments service places escrow hold
    const acceptRes = await coreHttp()
      .post(`/v1/posts/${post.id}/offers/${offerId}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    expect(acceptRes.body).toMatchObject({
      acceptedOfferId: offerId,
      heldAmount: 120.5,
      post: {
        id: post.id,
        status: 'assigned',
        assignedProviderId: provider.user.id,
      },
    });
    expect(acceptRes.body.paymentHoldId).toEqual(expect.any(String));

    // Verify Core DB state
    const dbPost = await coreDb
      .getRepository(JobPost)
      .findOneBy({ id: post.id });
    expect(dbPost).toMatchObject({
      status: 'assigned',
      assignedProviderId: provider.user.id,
    });
    const dbOffer = await coreDb
      .getRepository(Offer)
      .findOneBy({ id: offerId });
    expect(dbOffer?.status).toBe('accepted');

    // Verify Payments DB state & real Payments HTTP endpoints
    const dbPayment = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId });
    expect(dbPayment).toMatchObject({
      id: acceptRes.body.paymentHoldId,
      postId: post.id,
      offerId,
      clientId: client.user.id,
      providerId: provider.user.id,
      totalAmount: '120.50',
      status: 'held',
    });

    const clientPayments = await paymentsHttp()
      .get('/v1/payments/mine')
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    expect(clientPayments.body.data).toEqual([
      expect.objectContaining({
        id: acceptRes.body.paymentHoldId,
        offerId,
        totalAmount: 120.5,
        status: 'held',
      }),
    ]);

    const providerEarnings = await paymentsHttp()
      .get('/v1/payments/earnings')
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    expect(providerEarnings.body).toMatchObject({
      totalEarned: 0,
      heldPending: 120.5,
    });

    // Verify notifications were queued in Redis
    const queued = await takeNotifications((job) => job.postId === post.id);
    expect(queued.map((j) => j.type).sort()).toEqual([
      'offer.accepted',
      'offer.created',
    ]);
  });

  it('Two concurrent accepts on different offers -> only one succeeds (200), the other is rejected (409) and compensated', async () => {
    const client = await registerClient('ConcurrentClient');
    const provider1 = await registerVerifiedProvider('ProviderOne');
    const provider2 = await registerVerifiedProvider('ProviderTwo');
    const category = await seedCategory();

    const post = await createAsapPost(client.token, category.id, 180);

    const offer1Res = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider1.token}`)
      .send({ offeredPrice: 100 })
      .expect(201);
    const offer2Res = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider2.token}`)
      .send({ offeredPrice: 110 })
      .expect(201);

    const offer1Id: string = offer1Res.body.id;
    const offer2Id: string = offer2Res.body.id;

    // Fire two accepts at the exact same time
    const [res1, res2] = await Promise.all([
      coreHttp()
        .post(`/v1/posts/${post.id}/offers/${offer1Id}/accept`)
        .set('Authorization', `Bearer ${client.token}`),
      coreHttp()
        .post(`/v1/posts/${post.id}/offers/${offer2Id}/accept`)
        .set('Authorization', `Bearer ${client.token}`),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winner = res1.status === 200 ? res1 : res2;
    const loserOfferId =
      winner.body.acceptedOfferId === offer1Id ? offer2Id : offer1Id;

    // Verify DB reflects exactly one accepted offer and one rejected offer
    const offers = await coreDb.getRepository(Offer).find({
      where: { postId: post.id },
    });
    expect(
      offers.find((o) => o.id === winner.body.acceptedOfferId)?.status,
    ).toBe('accepted');
    expect(offers.find((o) => o.id === loserOfferId)?.status).toBe('rejected');

    // If the losing request created a payment hold before failing the Core TX,
    // Saga compensation must have queued refund_full and settled it safely.
    const loserPayment = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId: loserOfferId });
    if (loserPayment) {
      await waitForSettlementJob(loserOfferId);
      const settledLoser = await paymentsDb
        .getRepository(Payment)
        .findOneBy({ offerId: loserOfferId });
      expect(settledLoser?.status).toBe('refunded_full');
    }

    const winnerPayment = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId: winner.body.acceptedOfferId });
    expect(winnerPayment?.status).toBe('held');
  });

  it('Two concurrent accepts on the SAME offer -> only one succeeds (200), the other gets 409 without refunding the winning hold', async () => {
    const client = await registerClient('DoubleClickClient');
    const provider = await registerVerifiedProvider('DoubleClickProvider');
    const category = await seedCategory();

    const post = await createAsapPost(client.token, category.id, 150);

    const offerRes = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ offeredPrice: 95 })
      .expect(201);
    const offerId: string = offerRes.body.id;

    const [resA, resB] = await Promise.all([
      coreHttp()
        .post(`/v1/posts/${post.id}/offers/${offerId}/accept`)
        .set('Authorization', `Bearer ${client.token}`),
      coreHttp()
        .post(`/v1/posts/${post.id}/offers/${offerId}/accept`)
        .set('Authorization', `Bearer ${client.token}`),
    ]);

    expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([
      200, 409,
    ]);

    // Wait briefly to verify no spurious refund_full job was queued for the winning hold
    await new Promise((r) => setTimeout(r, 150));
    const payment = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId });
    expect(payment?.status).toBe('held');
  });

  it('Client cancels before departure (100% refund) vs after departure (50/50 split) vs while work is in progress (blocked)', async () => {
    const client = await registerClient('CancelClient');
    const provider1 = await registerVerifiedProvider('CancelProv1');
    const provider2 = await registerVerifiedProvider('CancelProv2');
    const provider3 = await registerVerifiedProvider('CancelProv3');
    const category = await seedCategory();

    const post = await createAsapPost(client.token, category.id, 200);

    // -----------------------------------------------------------------------
    // 1) Cancel BEFORE departure (status === 'assigned') -> 100% refund_full
    // -----------------------------------------------------------------------
    const offer1Res = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider1.token}`)
      .send({ offeredPrice: 80 })
      .expect(201);
    const offer1Id: string = offer1Res.body.id;

    await coreHttp()
      .post(`/v1/posts/${post.id}/offers/${offer1Id}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    const cancelAssignedRes = await coreHttp()
      .post(`/v1/posts/${post.id}/cancel-and-reopen`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ reason: 'Changed my mind before provider departed' })
      .expect(200);

    expect(cancelAssignedRes.body).toMatchObject({
      postStatusAtCancel: 'assigned',
      settlementQueued: 'refund_full',
      post: {
        id: post.id,
        status: 'open',
        assignedProviderId: null,
      },
    });

    await waitForSettlementJob(offer1Id);
    const payment1 = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId: offer1Id });
    expect(payment1).toMatchObject({
      status: 'refunded_full',
      clientRefundAmount: '80.00',
      providerPayoutAmount: '0.00',
      platformFeeAmount: '0.00',
    });

    // Cancelled provider cannot re-bid on the reopened post
    await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider1.token}`)
      .send({ offeredPrice: 75 })
      .expect(409);

    // -----------------------------------------------------------------------
    // 2) Cancel AFTER departure (status === 'on_the_way') -> 50/50 split
    // -----------------------------------------------------------------------
    const offer2Res = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider2.token}`)
      .send({ offeredPrice: 101.01 })
      .expect(201);
    const offer2Id: string = offer2Res.body.id;

    await coreHttp()
      .post(`/v1/posts/${post.id}/offers/${offer2Id}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    await coreHttp()
      .post(`/v1/posts/${post.id}/depart`)
      .set('Authorization', `Bearer ${provider2.token}`)
      .expect(200);

    const cancelOnTheWayRes = await coreHttp()
      .post(`/v1/posts/${post.id}/cancel-and-reopen`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ reason: 'Provider took a wrong route after departing' })
      .expect(200);

    expect(cancelOnTheWayRes.body).toMatchObject({
      postStatusAtCancel: 'on_the_way',
      settlementQueued: 'split_50_50',
      post: {
        id: post.id,
        status: 'open',
        assignedProviderId: null,
      },
    });

    await waitForSettlementJob(offer2Id);
    const payment2 = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId: offer2Id });
    expect(payment2).toMatchObject({
      status: 'split_50_50',
      providerPayoutAmount: '50.50',
      clientRefundAmount: '50.51',
      platformFeeAmount: '0.00',
    });

    // Both cancellations are recorded for Admin moderation
    const cancellations = await coreDb
      .getRepository(PostCancellation)
      .find({ where: { postId: post.id } });
    expect(cancellations).toHaveLength(2);

    // -----------------------------------------------------------------------
    // 3) Cancel while work is IN PROGRESS -> blocked with 409 Conflict
    // -----------------------------------------------------------------------
    const offer3Res = await coreHttp()
      .post(`/v1/posts/${post.id}/offers`)
      .set('Authorization', `Bearer ${provider3.token}`)
      .send({ offeredPrice: 120 })
      .expect(201);
    const offer3Id: string = offer3Res.body.id;

    await coreHttp()
      .post(`/v1/posts/${post.id}/offers/${offer3Id}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    await coreHttp()
      .post(`/v1/posts/${post.id}/depart`)
      .set('Authorization', `Bearer ${provider3.token}`)
      .expect(200);

    await coreHttp()
      .post(`/v1/posts/${post.id}/start`)
      .set('Authorization', `Bearer ${provider3.token}`)
      .expect(200);

    const blockedRes = await coreHttp()
      .post(`/v1/posts/${post.id}/cancel-and-reopen`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ reason: 'Attempting to cancel while work is in progress' })
      .expect(409);
    expect(blockedRes.body.error.code).toBe('CONFLICT');

    // Post remains in_progress and payment3 remains held
    const dbPost = await coreDb
      .getRepository(JobPost)
      .findOneBy({ id: post.id });
    expect(dbPost?.status).toBe('in_progress');
    const payment3 = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId: offer3Id });
    expect(payment3?.status).toBe('held');
  });

  it('Client completes the job with a rating + private admin note -> provider rating updates and payment release is queued & settled', async () => {
    const client = await registerClient('ReviewClient');
    const provider = await registerVerifiedProvider('RatedProvider');
    const category = await seedCategory();

    // Job 1: price 100.00, rating 5 + private admin note
    const post1 = await createAsapPost(client.token, category.id, 150);
    const offer1Res = await coreHttp()
      .post(`/v1/posts/${post1.id}/offers`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ offeredPrice: 100 })
      .expect(201);
    const offer1Id: string = offer1Res.body.id;

    await coreHttp()
      .post(`/v1/posts/${post1.id}/offers/${offer1Id}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    await coreHttp()
      .post(`/v1/posts/${post1.id}/depart`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    await coreHttp()
      .post(`/v1/posts/${post1.id}/start`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    const complete1Res = await coreHttp()
      .post(`/v1/posts/${post1.id}/complete`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({
        rating: 5,
        privateNote: 'Work was great; provider forgot protective shoe covers.',
      })
      .expect(200);

    expect(complete1Res.body).toMatchObject({
      postId: post1.id,
      status: 'completed',
      rating: 5,
      paymentReleaseQueued: true,
    });
    expect(complete1Res.body.completedAt).toEqual(expect.any(String));

    // Verify Review + AdminNote in Core DB
    const review1 = await coreDb
      .getRepository(Review)
      .findOneBy({ postId: post1.id });
    expect(review1).toMatchObject({
      postId: post1.id,
      clientId: client.user.id,
      providerId: provider.user.id,
      rating: 5,
    });

    const adminNote1 = await coreDb
      .getRepository(AdminNote)
      .findOneBy({ postId: post1.id });
    expect(adminNote1).toMatchObject({
      postId: post1.id,
      clientId: client.user.id,
      providerId: provider.user.id,
      noteText: 'Work was great; provider forgot protective shoe covers.',
      adminStatus: 'unread',
    });

    // Provider public & private profile reflect updated rating & count, and never leak privateNote
    const profileAfter1 = await coreHttp()
      .get(`/v1/providers/${provider.user.id}`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    expect(profileAfter1.body).toMatchObject({
      userId: provider.user.id,
      avgRating: 5,
      completedJobsCount: 1,
    });
    expect(JSON.stringify(profileAfter1.body)).not.toContain('shoe covers');

    // Wait for BullMQ settlement worker to release payment 1 (10% platform fee)
    await waitForSettlementJob(offer1Id);
    const payment1 = await paymentsDb
      .getRepository(Payment)
      .findOneBy({ offerId: offer1Id });
    expect(payment1).toMatchObject({
      status: 'released',
      totalAmount: '100.00',
      providerPayoutAmount: '90.00',
      platformFeeAmount: '10.00',
      clientRefundAmount: '0.00',
    });

    // Job 2: price 50.00, rating 3 -> avgRating becomes (5 + 3) / 2 = 4.00, completedJobsCount = 2
    const post2 = await createAsapPost(client.token, category.id, 100);
    const offer2Res = await coreHttp()
      .post(`/v1/posts/${post2.id}/offers`)
      .set('Authorization', `Bearer ${provider.token}`)
      .send({ offeredPrice: 50 })
      .expect(201);
    const offer2Id: string = offer2Res.body.id;

    await coreHttp()
      .post(`/v1/posts/${post2.id}/offers/${offer2Id}/accept`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);

    // Completing before provider departs or starts work must be rejected with 409
    const earlyAssignedRes = await coreHttp()
      .post(`/v1/posts/${post2.id}/complete`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ rating: 3 })
      .expect(409);
    expect(earlyAssignedRes.body.error.code).toBe('CONFLICT');

    await coreHttp()
      .post(`/v1/posts/${post2.id}/depart`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    const earlyOnTheWayRes = await coreHttp()
      .post(`/v1/posts/${post2.id}/complete`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ rating: 3 })
      .expect(409);
    expect(earlyOnTheWayRes.body.error.code).toBe('CONFLICT');

    await coreHttp()
      .post(`/v1/posts/${post2.id}/start`)
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);

    await coreHttp()
      .post(`/v1/posts/${post2.id}/complete`)
      .set('Authorization', `Bearer ${client.token}`)
      .send({ rating: 3 })
      .expect(200);

    await waitForSettlementJob(offer2Id);

    const profileAfter2 = await coreHttp()
      .get(`/v1/providers/${provider.user.id}`)
      .set('Authorization', `Bearer ${client.token}`)
      .expect(200);
    expect(profileAfter2.body).toMatchObject({
      avgRating: 4,
      completedJobsCount: 2,
    });

    // Provider earnings endpoint reflects both released jobs (90 + 45 = 135 SYP)
    const earnings = await paymentsHttp()
      .get('/v1/payments/earnings')
      .set('Authorization', `Bearer ${provider.token}`)
      .expect(200);
    expect(earnings.body).toMatchObject({
      totalEarned: 135,
      heldPending: 0,
    });

    // Verify job.completed notification(s) were queued
    const completedJobs = await takeNotifications(
      (job) =>
        job.type === 'job.completed' &&
        job.recipientUserId === provider.user.id,
    );
    expect(completedJobs).toHaveLength(2);
  });
});
