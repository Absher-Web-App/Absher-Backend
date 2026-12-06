import { createHash, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { getQueueToken } from '@nestjs/bullmq';
import { type ExecutionContext, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import { hash } from 'bcrypt';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppThrottlerGuard, configureApp, REDIS } from '@absher/common';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import {
  authThrottleConfig,
  DEFAULT_AUTH_THROTTLE,
} from '../config/auth-throttle.config.js';
import { jwtConfig } from '../config/jwt.config.js';
import { ProvidersService } from '../providers/providers.service.js';
import { UsersService } from '../users/users.service.js';
import { AuthController } from './auth.controller.js';
import { AuthRateLimitService } from './auth-rate-limit.service.js';
import { AuthService } from './auth.service.js';
import {
  AUTH_THROTTLE_BUCKET_KEY,
  type AuthThrottleBucket,
} from './auth-throttle.decorator.js';

function createStatefulStorage(): {
  storage: ThrottlerStorage;
  failNext: (err: Error | null) => void;
} {
  const counts = new Map<string, { hits: number; expiresAt: number }>();
  let forcedError: Error | null = null;
  return {
    failNext(err: Error | null) {
      forcedError = err;
    },
    storage: {
      async increment(
        key: string,
        ttl: number,
        limit: number,
        blockDuration: number,
      ): Promise<ThrottlerStorageRecord> {
        if (forcedError) throw forcedError;
        const now = Date.now();
        const existing = counts.get(key);
        if (!existing || existing.expiresAt <= now) {
          counts.set(key, { hits: 1, expiresAt: now + ttl });
          return {
            totalHits: 1,
            timeToExpire: Math.max(1, Math.ceil(ttl / 1000)),
            isBlocked: false,
            timeToBlockExpire: 0,
          };
        }
        existing.hits += 1;
        const remaining = Math.max(
          1,
          Math.ceil((existing.expiresAt - now) / 1000),
        );
        const isBlocked = existing.hits > limit;
        return {
          totalHits: existing.hits,
          timeToExpire: remaining,
          isBlocked,
          timeToBlockExpire: isBlocked
            ? blockDuration > 0
              ? Math.max(1, Math.ceil(blockDuration / 1000))
              : remaining
            : 0,
        };
      },
    },
  };
}

function createInMemoryRedis() {
  const counters = new Map<string, { value: number; expiresAt: number }>();
  let forcedError: Error | null = null;

  const read = (key: string) => {
    const entry = counters.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      counters.delete(key);
      return null;
    }
    return entry;
  };

  return {
    failNext(err: Error | null) {
      forcedError = err;
    },
    client: {
      eval: vi.fn(
        async (
          script: string,
          numKeys: number,
          ...args: Array<string | number>
        ) => {
          if (forcedError) throw forcedError;
          const keys = args.slice(0, numKeys) as string[];
          const argv = args.slice(numKeys).map(Number);

          if (script.includes('maxBlockMs')) {
            let maxBlockMs = 0;
            for (let i = 0; i < keys.length; i++) {
              const entry = read(keys[i]!);
              if (entry && entry.value >= argv[i]!) {
                const pttl = Math.max(1, entry.expiresAt - Date.now());
                if (pttl > maxBlockMs) maxBlockMs = pttl;
              }
            }
            return maxBlockMs;
          }

          if (script.includes('windowMs')) {
            const windowMs = argv[0]!;
            for (const key of keys) {
              const existing = read(key);
              if (!existing) {
                counters.set(key, {
                  value: 1,
                  expiresAt: Date.now() + windowMs,
                });
              } else {
                existing.value += 1;
              }
            }
            return 1;
          }

          const ttlMs = argv[0]!;
          const limit = argv[1]!;
          const key = keys[0]!;
          const existing = read(key);
          let entry: { value: number; expiresAt: number };
          if (!existing) {
            entry = { value: 1, expiresAt: Date.now() + ttlMs };
            counters.set(key, entry);
          } else {
            existing.value += 1;
            entry = existing;
          }
          return entry.value > limit
            ? Math.max(1, entry.expiresAt - Date.now())
            : 0;
        },
      ),
      del: vi.fn(async (...keys: string[]) => {
        if (forcedError) throw forcedError;
        let deleted = 0;
        for (const key of keys) {
          if (counters.delete(key)) deleted += 1;
        }
        return deleted;
      }),
    },
  };
}

function extractRefreshCookie(
  setCookie: string | string[] | undefined,
): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) throw new Error('Expected set-cookie header');
  return first.split(';')[0]!;
}

describe('BE-03: Auth shared-IP session restoration, sign-in, and abuse throttling (HTTP)', () => {
  let app: INestApplication<Server>;
  let throttlerState: ReturnType<typeof createStatefulStorage>;
  let redisState: ReturnType<typeof createInMemoryRedis>;
  let usersByEmail: Map<
    string,
    {
      id: string;
      fullName: string;
      email: string;
      phone: string;
      city: string;
      role: 'client' | 'provider' | 'admin';
      avatarUrl: null;
      isSuspended: boolean;
      createdAt: Date;
      passwordHash: string;
      refreshTokenHash: string | null;
      refreshTokenExpiresAt: Date | null;
    }
  >;

  beforeEach(async () => {
    throttlerState = createStatefulStorage();
    redisState = createInMemoryRedis();
    const passwordHash = await hash('AbsherDemo123!', 4);
    const makeUser = (
      email: string,
      role: 'client' | 'provider' | 'admin',
    ) => ({
      id: randomUUID(),
      fullName: `Demo ${role}`,
      email,
      phone: '+963900000000',
      city: 'Damascus',
      role,
      avatarUrl: null,
      isSuspended: false,
      createdAt: new Date(),
      passwordHash,
      refreshTokenHash: null as string | null,
      refreshTokenExpiresAt: null as Date | null,
    });

    usersByEmail = new Map([
      ['client@absher.sy', makeUser('client@absher.sy', 'client')],
      [
        'provider.verified@absher.sy',
        makeUser('provider.verified@absher.sy', 'provider'),
      ],
      [
        'provider.pending@absher.sy',
        makeUser('provider.pending@absher.sy', 'provider'),
      ],
      ['admin@absher.sy', makeUser('admin@absher.sy', 'admin')],
      ['client2@absher.sy', makeUser('client2@absher.sy', 'client')],
      ['client3@absher.sy', makeUser('client3@absher.sy', 'client')],
    ]);

    const usersService = {
      findByEmail: vi.fn(
        async (email: string) => usersByEmail.get(email) ?? null,
      ),
      findByRefreshTokenHash: vi.fn(async (tokenHash: string) => {
        for (const u of usersByEmail.values()) {
          if (u.refreshTokenHash === tokenHash) return u;
        }
        return null;
      }),
      updateRefreshSession: vi.fn(
        async (
          userId: string,
          fields: {
            refreshTokenHash: string | null;
            refreshTokenExpiresAt: Date | null;
          },
        ) => {
          for (const u of usersByEmail.values()) {
            if (u.id === userId) {
              u.refreshTokenHash = fields.refreshTokenHash;
              u.refreshTokenExpiresAt = fields.refreshTokenExpiresAt;
            }
          }
        },
      ),
      rotateRefreshSession: vi.fn(
        async (
          userId: string,
          currentHash: string,
          next: {
            refreshTokenHash: string;
            refreshTokenExpiresAt: Date;
          },
        ) => {
          for (const u of usersByEmail.values()) {
            if (u.id === userId && u.refreshTokenHash === currentHash) {
              u.refreshTokenHash = next.refreshTokenHash;
              u.refreshTokenExpiresAt = next.refreshTokenExpiresAt;
              return true;
            }
          }
          return false;
        },
      ),
      clearExpiredRefreshSession: vi.fn().mockResolvedValue(false),
    };

    const throttleCfg = { ...DEFAULT_AUTH_THROTTLE };
    const resolvePolicy = (ctx: ExecutionContext) => {
      const bucket =
        (Reflect.getMetadata(AUTH_THROTTLE_BUCKET_KEY, ctx.getHandler()) as
          AuthThrottleBucket | undefined) ??
        (Reflect.getMetadata(AUTH_THROTTLE_BUCKET_KEY, ctx.getClass()) as
          AuthThrottleBucket | undefined);
      switch (bucket) {
        case 'refresh':
          return {
            limit: throttleCfg.refreshLimit,
            ttl: throttleCfg.refreshTtlMs,
          };
        case 'login':
          return {
            limit: throttleCfg.loginIpLimit,
            ttl: throttleCfg.loginIpTtlMs,
          };
        case 'register':
          return {
            limit: throttleCfg.registerLimit,
            ttl: throttleCfg.registerTtlMs,
          };
        case 'registerVerify':
          return {
            limit: throttleCfg.registerVerifyLimit,
            ttl: throttleCfg.registerOtpTtlMs,
          };
        case 'registerResend':
          return {
            limit: throttleCfg.registerResendLimit,
            ttl: throttleCfg.registerOtpTtlMs,
          };
        case 'passwordForgot':
          return {
            limit: throttleCfg.passwordForgotLimit,
            ttl: throttleCfg.passwordTtlMs,
          };
        case 'passwordVerify':
          return {
            limit: throttleCfg.passwordVerifyLimit,
            ttl: throttleCfg.passwordTtlMs,
          };
        case 'passwordReset':
          return {
            limit: throttleCfg.passwordResetLimit,
            ttl: throttleCfg.passwordTtlMs,
          };
        default:
          return { limit: 120, ttl: 60_000 };
      }
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [
            {
              name: 'default',
              ttl: (ctx) => resolvePolicy(ctx).ttl,
              limit: (ctx) => resolvePolicy(ctx).limit,
              blockDuration: 0,
            },
          ],
          storage: throttlerState.storage,
        }),
      ],
      controllers: [AuthController],
      providers: [
        AuthService,
        AuthRateLimitService,
        { provide: APP_GUARD, useClass: AppThrottlerGuard },
        { provide: UsersService, useValue: usersService },
        {
          provide: ProvidersService,
          useValue: { createInitialProfile: vi.fn() },
        },
        {
          provide: JwtService,
          useValue: {
            sign: vi.fn().mockReturnValue('signed-jwt'),
            decode: vi.fn().mockReturnValue({ iat: 100, exp: 1000 }),
          },
        },
        { provide: DataSource, useValue: { transaction: vi.fn() } },
        {
          provide: jwtConfig.KEY,
          useValue: { isProduction: false, refreshTtlDays: 7 },
        },
        { provide: authThrottleConfig.KEY, useValue: throttleCfg },
        { provide: REDIS, useValue: redisState.client as unknown as Redis },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: { add: vi.fn() },
        },
      ],
    }).compile();

    app = configureApp(moduleRef.createNestApplication(), {
      trustProxy: 'loopback',
    });
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('allows parallel guest bootstrap, valid multi-role sign-ins, and token rotations on one shared IP', async () => {
    const http = request(app.getHttpServer());
    const sharedIp = '203.0.113.55';

    // 10 guest cold boots without cookies should all receive clean 401 (never 429)
    for (let i = 0; i < 10; i++) {
      await http
        .post('/v1/auth/refresh')
        .set('X-Forwarded-For', sharedIp)
        .expect(401);
    }

    // 6 distinct valid accounts (Client, Verified Provider, Pending Provider, Admin, + 2 clients)
    // signing in from the same shared IP all succeed (previously failed with 429 after 5)
    const cookies: string[] = [];
    for (const email of usersByEmail.keys()) {
      const res = await http
        .post('/v1/auth/login')
        .set('X-Forwarded-For', sharedIp)
        .send({ email, password: 'AbsherDemo123!' })
        .expect(200);
      cookies.push(extractRefreshCookie(res.headers['set-cookie']));
    }

    // Each signed-in user rotates their refresh token cleanly on the same shared IP
    for (const cookie of cookies) {
      await http
        .post('/v1/auth/refresh')
        .set('X-Forwarded-For', sharedIp)
        .set('Cookie', cookie)
        .expect(200);
    }
  });

  it('throttles repeated bad password attempts with usable Retry-After without locking out other users on the same IP', async () => {
    const http = request(app.getHttpServer());
    const sharedIp = '203.0.113.77';

    // 5 wrong passwords for one account -> 401
    for (let i = 0; i < 5; i++) {
      await http
        .post('/v1/auth/login')
        .set('X-Forwarded-For', sharedIp)
        .send({ email: 'client@absher.sy', password: 'WrongPassword!' })
        .expect(401);
    }

    // 6th attempt -> 429 with Retry-After, CORS exposed header, and JSON retryAfterSeconds
    const blocked = await http
      .post('/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'client@absher.sy', password: 'WrongPassword!' })
      .expect(429);

    const retryAfter = Number(blocked.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(blocked.headers['access-control-expose-headers']).toContain(
      'Retry-After',
    );
    expect(blocked.body).toEqual({
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: expect.stringContaining(`${retryAfter}`),
        retryAfterSeconds: retryAfter,
        details: [],
      },
    });

    // Meanwhile, Admin on the exact same shared IP still signs in with 200
    await http
      .post('/v1/auth/login')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'admin@absher.sy', password: 'AbsherDemo123!' })
      .expect(200);
  });

  it('caps a stale refresh cookie replay loop while keeping other users on the same IP working', async () => {
    const http = request(app.getHttpServer());
    const sharedIp = '203.0.113.88';

    // Login as admin to obtain a valid session cookie on this IP
    const adminLogin = await http
      .post('/v1/auth/login')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'admin@absher.sy', password: 'AbsherDemo123!' })
      .expect(200);
    const adminCookie = extractRefreshCookie(adminLogin.headers['set-cookie']);

    // A buggy tab loops 5 times on the exact same stale cookie -> 401
    for (let i = 0; i < 5; i++) {
      await http
        .post('/v1/auth/refresh')
        .set('X-Forwarded-For', sharedIp)
        .set('Cookie', 'absher_refresh_token=stale-looping-token')
        .expect(401);
    }

    // 6th replay of the exact same stale cookie -> 429 with usable Retry-After
    const throttled = await http
      .post('/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('X-Forwarded-For', sharedIp)
      .set('Cookie', 'absher_refresh_token=stale-looping-token')
      .expect(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(throttled.body.error.retryAfterSeconds).toBe(
      Number(throttled.headers['retry-after']),
    );

    // Admin's valid refresh on the exact same IP still succeeds with 200
    await http
      .post('/v1/auth/refresh')
      .set('X-Forwarded-For', sharedIp)
      .set('Cookie', adminCookie)
      .expect(200);
  });

  it('fails closed (503) on login & password/forgot during Redis outage while failing open on refresh', async () => {
    const http = request(app.getHttpServer());
    const sharedIp = '203.0.113.99';

    // Seed a valid refresh token for client before simulating Redis outage
    const validToken = 'valid-token-before-outage';
    const client = usersByEmail.get('client@absher.sy')!;
    client.refreshTokenHash = createHash('sha256')
      .update(validToken)
      .digest('hex');
    client.refreshTokenExpiresAt = new Date(Date.now() + 3_600_000);

    throttlerState.failNext(new Error('Redis ECONNREFUSED'));
    redisState.failNext(new Error('Redis ECONNREFUSED'));

    const loginRes = await http
      .post('/v1/auth/login')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'client@absher.sy', password: 'AbsherDemo123!' })
      .expect(503);
    expect(loginRes.body.error.code).toBe('SERVICE_UNAVAILABLE');

    const forgotRes = await http
      .post('/v1/auth/password/forgot')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'client@absher.sy' })
      .expect(503);
    expect(forgotRes.body.error.code).toBe('SERVICE_UNAVAILABLE');

    const verifyRegRes = await http
      .post('/v1/auth/register/verify')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'client@absher.sy', code: '123456' })
      .expect(503);
    expect(verifyRegRes.body.error.code).toBe('SERVICE_UNAVAILABLE');

    const resendRegRes = await http
      .post('/v1/auth/register/resend')
      .set('X-Forwarded-For', sharedIp)
      .send({ email: 'client@absher.sy' })
      .expect(503);
    expect(resendRegRes.body.error.code).toBe('SERVICE_UNAVAILABLE');

    // Refresh fails open so active sessions are not broken by a brief Redis blip
    await http
      .post('/v1/auth/refresh')
      .set('X-Forwarded-For', sharedIp)
      .set('Cookie', `absher_refresh_token=${validToken}`)
      .expect(200);
  });
});
