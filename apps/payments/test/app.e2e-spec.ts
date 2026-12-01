import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { UnrecoverableError } from 'bullmq';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { configureApp, type JwtPayload, REDIS } from '@absher/common';
import { PaymentsModule } from '../src/payments.module.js';
import { PaymentsService } from '../src/payments.service.js';

describe('Payments Service (e2e)', () => {
  let app: INestApplication<Server>;
  let dataSource: DataSource;
  let paymentsService: PaymentsService;
  let redis: Redis;
  let internalApiKey: string;
  let jwtService: JwtService;

  const clearThrottleKeys = async (): Promise<void> => {
    if (!redis) return;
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

  const clientId = '11111111-1111-4111-8111-111111111111';
  const otherClientId = '99999999-9999-4999-8999-999999999999';
  const providerId = '33333333-3333-4333-8333-333333333333';
  const otherProviderId = '88888888-8888-4888-8888-888888888888';

  const signToken = (payload: JwtPayload): string => jwtService.sign(payload);

  const basePayload = {
    postId: '22222222-2222-4222-8222-222222222222',
    offerId: '44444444-4444-4444-8444-444444444444',
    clientId,
    providerId,
    totalAmount: 65.5,
  };

  beforeAll(async () => {
    const dbUrl = process.env.PAYMENTS_DATABASE_URL ?? '';
    if (!new URL(dbUrl).pathname.endsWith('_test')) {
      throw new Error(
        'Refusing to run payments E2E against a non-test database',
      );
    }

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PaymentsModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app, { excludePrefix: ['internal/payments/hold'] });
    await app.init();

    dataSource = app.get(DataSource);
    paymentsService = app.get(PaymentsService);
    redis = app.get<Redis>(REDIS);
    internalApiKey = process.env.INTERNAL_API_KEY ?? '';
    jwtService = new JwtService({ secret: process.env.JWT_SECRET });
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE payments RESTART IDENTITY CASCADE');
    await clearThrottleKeys();
  });

  afterAll(async () => {
    await clearThrottleKeys();
    await app?.close();
  });

  it('GET /v1/health/live returns 200 ok without auth', async () => {
    await request(app.getHttpServer())
      .get('/v1/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET /v1/health returns 200 ok with database & redis up', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/health')
      .expect(200);

    expect(res.body.status).toBe('ok');
    expect(res.body.details.database.status).toBe('up');
    expect(res.body.details.redis.status).toBe('up');
  });

  it('POST /v1/internal/payments/hold returns 404 (excluded from /v1 prefix)', async () => {
    await request(app.getHttpServer())
      .post('/v1/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', `hold-${basePayload.offerId}`)
      .send(basePayload)
      .expect(404);
  });

  it('POST /internal/payments/hold rejects missing or wrong x-internal-api-key with 401', async () => {
    await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('Idempotency-Key', `hold-${basePayload.offerId}`)
      .send(basePayload)
      .expect(401);

    await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', 'wrong-key')
      .set('Idempotency-Key', `hold-${basePayload.offerId}`)
      .send(basePayload)
      .expect(401);
  });

  it('POST /internal/payments/hold rejects missing Idempotency-Key with 400', async () => {
    const res = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .send(basePayload)
      .expect(400);

    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /internal/payments/hold creates hold (201) and replays idempotently (200)', async () => {
    const key = `hold-${basePayload.offerId}`;

    const first = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', key)
      .send(basePayload)
      .expect(201);

    expect(first.body).toMatchObject({
      postId: basePayload.postId,
      offerId: basePayload.offerId,
      clientId: basePayload.clientId,
      providerId: basePayload.providerId,
      totalAmount: 65.5,
      providerPayoutAmount: 0,
      clientRefundAmount: 0,
      platformFeeAmount: 0,
      status: 'held',
      settledAt: null,
    });
    expect(first.body.idempotencyKey).toBeUndefined();

    const replay = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', key)
      .send(basePayload)
      .expect(200);

    expect(replay.body.id).toBe(first.body.id);

    const rows: Array<{ count: string }> = await dataSource.query(
      'SELECT COUNT(*)::text AS count FROM payments',
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('treats UUIDs as case-insensitive for hold replay and settlement', async () => {
    const lower = {
      postId: 'abcdefab-cdef-4abc-8def-abcdefabcde1',
      offerId: 'abcdefab-cdef-4abc-8def-abcdefabcde2',
      clientId: 'abcdefab-cdef-4abc-8def-abcdefabcde3',
      providerId: 'abcdefab-cdef-4abc-8def-abcdefabcde4',
    };
    const upper = {
      postId: lower.postId.toUpperCase(),
      offerId: lower.offerId.toUpperCase(),
      clientId: lower.clientId.toUpperCase(),
      providerId: lower.providerId.toUpperCase(),
    };
    const hold = (ids: typeof lower) =>
      request(app.getHttpServer())
        .post('/internal/payments/hold')
        .set('x-internal-api-key', internalApiKey)
        .set('Idempotency-Key', 'hold-mixed-case')
        .send({ ...ids, totalAmount: 50 });

    const first = await hold(upper).expect(201);
    expect(first.body).toMatchObject(lower);
    for (const ids of [upper, lower]) {
      const replay = await hold(ids).expect(200);
      expect(replay.body.id).toBe(first.body.id);
    }

    const settled = await paymentsService.settlePayment({
      offerId: upper.offerId,
      postId: upper.postId,
      action: 'release',
    });
    expect(settled.status).toBe('released');
  });

  it('POST /internal/payments/hold validates fields, forbids extra keys, and rejects oversized or scientific-notation totalAmount with 400', async () => {
    const key = `hold-${basePayload.offerId}`;

    const overflowRes = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', key)
      .send({ ...basePayload, totalAmount: 1e10 })
      .expect(400);
    expect(overflowRes.body.error.code).toBe('VALIDATION_FAILED');

    const expRes = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', key)
      .send({ ...basePayload, totalAmount: 1e-7 })
      .expect(400);
    expect(expRes.body.error.code).toBe('VALIDATION_FAILED');

    const longKeyRes = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', 'k'.repeat(256))
      .send(basePayload)
      .expect(400);
    expect(longKeyRes.body.error.code).toBe('VALIDATION_FAILED');

    const extraFieldRes = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', key)
      .send({ ...basePayload, status: 'released' })
      .expect(400);
    expect(extraFieldRes.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('POST /internal/payments/hold returns 409 CONFLICT on conflicting offerId or any mismatched replay field', async () => {
    const key = `hold-${basePayload.offerId}`;

    await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', key)
      .send(basePayload)
      .expect(201);

    const diffKeyRes = await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', `${key}-different`)
      .send(basePayload)
      .expect(409);
    expect(diffKeyRes.body.error.code).toBe('CONFLICT');

    for (const override of [
      { totalAmount: 99 },
      { postId: '22222222-2222-4222-8222-222222222299' },
      { clientId: otherClientId },
      { providerId: otherProviderId },
      { offerId: '44444444-4444-4444-8444-444444444499' },
    ]) {
      const mismatchRes = await request(app.getHttpServer())
        .post('/internal/payments/hold')
        .set('x-internal-api-key', internalApiKey)
        .set('Idempotency-Key', key)
        .send({ ...basePayload, ...override })
        .expect(409);
      expect(mismatchRes.body.error.code).toBe('CONFLICT');
    }
  });

  it('POST /internal/payments/hold handles concurrent duplicate requests cleanly without 500s', async () => {
    const key = `hold-${basePayload.offerId}`;

    const [a, b] = await Promise.all([
      request(app.getHttpServer())
        .post('/internal/payments/hold')
        .set('x-internal-api-key', internalApiKey)
        .set('Idempotency-Key', key)
        .send(basePayload),
      request(app.getHttpServer())
        .post('/internal/payments/hold')
        .set('x-internal-api-key', internalApiKey)
        .set('Idempotency-Key', key)
        .send(basePayload),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id);

    const rows: Array<{ count: string }> = await dataSource.query(
      'SELECT COUNT(*)::text AS count FROM payments',
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('GET /v1/payments/mine enforces JWT (401 incl. expired), client role (403), and Query DTO validation (400)', async () => {
    const unauth = await request(app.getHttpServer())
      .get('/v1/payments/mine')
      .expect(401);
    expect(unauth.body.error.code).toBe('UNAUTHORIZED');

    const expiredToken = jwtService.sign(
      { sub: clientId, email: 'client@absher.sa', role: 'client' },
      { expiresIn: -10 },
    );
    const expired = await request(app.getHttpServer())
      .get('/v1/payments/mine')
      .set('Authorization', `Bearer ${expiredToken}`)
      .expect(401);
    expect(expired.body.error.code).toBe('UNAUTHORIZED');

    const providerToken = signToken({
      sub: providerId,
      email: 'provider@absher.sa',
      role: 'provider',
    });
    const wrongRole = await request(app.getHttpServer())
      .get('/v1/payments/mine')
      .set('Authorization', `Bearer ${providerToken}`)
      .expect(403);
    expect(wrongRole.body.error.code).toBe('FORBIDDEN');

    const clientToken = signToken({
      sub: clientId,
      email: 'client@absher.sa',
      role: 'client',
    });
    await request(app.getHttpServer())
      .get('/v1/payments/mine?page=abc')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(400);

    await request(app.getHttpServer())
      .get('/v1/payments/mine?limit=51')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(400);
  });

  it.each([
    ['/v1/payments/mine', 'client'],
    ['/v1/payments/earnings', 'provider'],
  ] as const)('%s limits page to 2147483647', async (path, role) => {
    const token = signToken({
      sub: role === 'client' ? clientId : providerId,
      email: `${role}@absher.sa`,
      role,
    });
    const list = (page: string) =>
      request(app.getHttpServer())
        .get(path)
        .query({ page, limit: 50 })
        .set('Authorization', `Bearer ${token}`);

    await list('2147483647').expect(200);
    for (const page of ['2147483648', '1000000000000000000']) {
      const invalid = await list(page).expect(400);
      expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('GET /v1/payments/mine returns only caller payments ordered newest-first with pagination', async () => {
    await dataSource.query(
      `INSERT INTO payments (id, post_id, offer_id, client_id, provider_id, idempotency_key, total_amount, status, held_at)
       VALUES
         ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', $1, '44444444-4444-4444-8444-444444444401', $2, $3, 'hold-1', 50.00, 'held', '2026-11-29T08:00:00Z'),
         ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', $1, '44444444-4444-4444-8444-444444444402', $2, $3, 'hold-2', 75.25, 'held', '2026-11-29T09:00:00Z'),
         ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', $1, '44444444-4444-4444-8444-444444444403', $4, $3, 'hold-3', 99.00, 'held', '2026-11-29T10:00:00Z')`,
      [basePayload.postId, clientId, providerId, otherClientId],
    );

    const clientToken = signToken({
      sub: clientId,
      email: 'client@absher.sa',
      role: 'client',
    });

    const page1 = await request(app.getHttpServer())
      .get('/v1/payments/mine?page=1&limit=1')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(200);

    expect(page1.body.total).toBe(2);
    expect(page1.body.page).toBe(1);
    expect(page1.body.limit).toBe(1);
    expect(page1.body.data).toHaveLength(1);
    expect(page1.body.data[0].id).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2');
    expect(page1.body.data[0].totalAmount).toBe(75.25);
    expect(page1.body.data[0].idempotencyKey).toBeUndefined();

    const page2 = await request(app.getHttpServer())
      .get('/v1/payments/mine?page=2&limit=1')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(200);

    expect(page2.body.data[0].id).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1');
  });

  it('GET /v1/payments/earnings enforces JWT (401), provider role (403), and aggregates totals accurately', async () => {
    await request(app.getHttpServer()).get('/v1/payments/earnings').expect(401);

    const clientToken = signToken({
      sub: clientId,
      email: 'client@absher.sa',
      role: 'client',
    });
    await request(app.getHttpServer())
      .get('/v1/payments/earnings')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(403);

    await dataSource.query(
      `INSERT INTO payments (
         id, post_id, offer_id, client_id, provider_id, idempotency_key,
         total_amount, provider_payout_amount, client_refund_amount, platform_fee_amount,
         status, held_at, settled_at
       )
       VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', $1, '44444444-4444-4444-8444-444444444501', $2, $3, 'hold-e1', 100.00, 90.00, 0.00, 10.00, 'released', '2026-11-29T07:00:00Z', '2026-11-29T07:30:00Z'),
         ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', $1, '44444444-4444-4444-8444-444444444502', $2, $3, 'hold-e2', 15.01, 7.50, 7.51, 0.00, 'split_50_50', '2026-11-29T08:00:00Z', '2026-11-29T08:30:00Z'),
         ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3', $1, '44444444-4444-4444-8444-444444444503', $2, $3, 'hold-e3', 40.00, 0.00, 40.00, 0.00, 'refunded_full', '2026-11-29T09:00:00Z', '2026-11-29T09:30:00Z'),
         ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4', $1, '44444444-4444-4444-8444-444444444504', $2, $3, 'hold-e4', 65.00, 0.00, 0.00, 0.00, 'held', '2026-11-29T10:00:00Z', NULL),
         ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5', $1, '44444444-4444-4444-8444-444444444505', $2, $4, 'hold-e5', 500.00, 450.00, 0.00, 50.00, 'released', '2026-11-29T11:00:00Z', '2026-11-29T11:30:00Z')`,
      [basePayload.postId, clientId, providerId, otherProviderId],
    );

    const providerToken = signToken({
      sub: providerId,
      email: 'provider@absher.sa',
      role: 'provider',
    });

    const res = await request(app.getHttpServer())
      .get('/v1/payments/earnings?page=1&limit=2')
      .set('Authorization', `Bearer ${providerToken}`)
      .expect(200);

    expect(res.body.totalEarned).toBe(97.5);
    expect(res.body.heldPending).toBe(65);
    expect(res.body.payouts.total).toBe(4);
    expect(res.body.payouts.page).toBe(1);
    expect(res.body.payouts.limit).toBe(2);
    expect(res.body.payouts.data).toHaveLength(2);
    expect(res.body.payouts.data[0].id).toBe(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4',
    );
    expect(res.body.payouts.data[1].id).toBe(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3',
    );
  });

  it('settlePayment enforces chk_payments_conservation across split_50_50, release, refund_full, and is idempotent', async () => {
    const offerSplit = '44444444-4444-4444-8444-444444444601';
    const offerRelease = '44444444-4444-4444-8444-444444444602';
    const offerRefund = '44444444-4444-4444-8444-444444444603';

    await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', `hold-${offerSplit}`)
      .send({ ...basePayload, offerId: offerSplit, totalAmount: 15.01 })
      .expect(201);

    await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', `hold-${offerRelease}`)
      .send({ ...basePayload, offerId: offerRelease, totalAmount: 65.5 })
      .expect(201);

    await request(app.getHttpServer())
      .post('/internal/payments/hold')
      .set('x-internal-api-key', internalApiKey)
      .set('Idempotency-Key', `hold-${offerRefund}`)
      .send({ ...basePayload, offerId: offerRefund, totalAmount: 40 })
      .expect(201);

    const splitResult = await paymentsService.settlePayment({
      offerId: offerSplit,
      postId: basePayload.postId,
      action: 'split_50_50',
    });
    expect(splitResult.status).toBe('split_50_50');
    expect(splitResult.providerPayoutAmount).toBe('7.50');
    expect(splitResult.clientRefundAmount).toBe('7.51');
    expect(splitResult.platformFeeAmount).toBe('0.00');
    expect(splitResult.settledAt).toBeInstanceOf(Date);

    // Idempotent replay with a different action must NOT overwrite already-settled row
    const replayed = await paymentsService.settlePayment({
      offerId: offerSplit,
      postId: basePayload.postId,
      action: 'refund_full',
    });
    expect(replayed.status).toBe('split_50_50');
    expect(replayed.providerPayoutAmount).toBe('7.50');

    const releaseResult = await paymentsService.settlePayment({
      offerId: offerRelease,
      postId: basePayload.postId,
      action: 'release',
    });
    expect(releaseResult.status).toBe('released');
    expect(releaseResult.providerPayoutAmount).toBe('58.95');
    expect(releaseResult.platformFeeAmount).toBe('6.55');

    const refundResult = await paymentsService.settlePayment({
      offerId: offerRefund,
      postId: basePayload.postId,
      action: 'refund_full',
    });
    expect(refundResult.status).toBe('refunded_full');
    expect(refundResult.clientRefundAmount).toBe('40.00');

    await expect(
      paymentsService.settlePayment({
        offerId: '44444444-4444-4444-8444-444444449999',
        postId: basePayload.postId,
        action: 'release',
      }),
    ).rejects.toThrow(UnrecoverableError);

    await expect(
      dataSource.query(
        `UPDATE payments SET provider_payout_amount = 999.00 WHERE offer_id = $1`,
        [offerSplit],
      ),
    ).rejects.toThrow(/chk_payments_conservation/);
  });

  it('ThrottlerGuard enforces Redis-backed rate limiting (429) on public user routes', async () => {
    const clientToken = signToken({
      sub: clientId,
      email: 'client@absher.sa',
      role: 'client',
    });

    for (let batch = 0; batch < 4; batch++) {
      await Promise.all(
        Array.from({ length: 30 }, () =>
          request(app.getHttpServer())
            .get('/v1/payments/mine')
            .set('Authorization', `Bearer ${clientToken}`)
            .expect(200),
        ),
      );
    }

    const throttled = await request(app.getHttpServer())
      .get('/v1/payments/mine')
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(429);
    expect(throttled.body.error.code).toBe('TOO_MANY_REQUESTS');

    const [, throttleKeys] = await redis.scan(
      '0',
      'MATCH',
      'throttle:*',
      'COUNT',
      100,
    );
    expect(throttleKeys.length).toBeGreaterThan(0);
    const pttl = await redis.pttl(throttleKeys[0]!);
    expect(pttl).toBeGreaterThan(0);
  });
});
