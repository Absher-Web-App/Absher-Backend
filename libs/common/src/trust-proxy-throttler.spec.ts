import {
  type CanActivate,
  Controller,
  Get,
  type INestApplication,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import type { Request } from 'express';
import type { Server } from 'node:http';
import request from 'supertest';
import {
  AppThrottlerGuard,
  configureApp,
  parseTrustProxy,
} from '@absher/common';

function createInMemoryStorage(): ThrottlerStorage {
  const counts = new Map<string, { hits: number; expiresAt: number }>();
  return {
    async increment(
      key: string,
      ttl: number,
      limit: number,
      blockDuration: number,
    ): Promise<ThrottlerStorageRecord> {
      const now = Date.now();
      const existing = counts.get(key);
      if (!existing || existing.expiresAt <= now) {
        counts.set(key, { hits: 1, expiresAt: now + ttl });
        return {
          totalHits: 1,
          timeToExpire: Math.ceil(ttl / 1000),
          isBlocked: false,
          timeToBlockExpire: 0,
        };
      }

      existing.hits += 1;
      const isBlocked = existing.hits > limit;
      return {
        totalHits: existing.hits,
        timeToExpire: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
        isBlocked,
        timeToBlockExpire: isBlocked
          ? Math.ceil((blockDuration || ttl) / 1000)
          : 0,
      };
    },
  };
}

@Controller('proxy-test')
class ProxyTestController {
  @Get('ip')
  getIp(@Req() req: Request) {
    return { ip: req.ip };
  }
}

describe('Gateway-aware throttling and trust proxy policy', () => {
  it('disallows TRUST_PROXY=true', () => {
    expect(() => parseTrustProxy('true')).toThrow(/unsafe and disallowed/);
  });

  it('ignores spoofed X-Forwarded-For from direct untrusted callers under default uniquelocal policy', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 2 }],
          storage: createInMemoryStorage(),
        }),
      ],
      controllers: [ProxyTestController],
      providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
    }).compile();

    const app: INestApplication<Server> = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    try {
      const r1 = await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('X-Forwarded-For', '203.0.113.10')
        .expect(200);
      expect(r1.body.ip).not.toBe('203.0.113.10');

      await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('X-Forwarded-For', '198.51.100.20')
        .expect(200);

      // 3rd request even with a different spoofed IP hits the same direct-caller bucket -> 429
      await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('X-Forwarded-For', '192.0.2.99')
        .expect(429);
    } finally {
      await app.close();
    }
  });

  it('isolates rate-limit buckets per client IP when arriving from a trusted proxy hop', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 2 }],
          storage: createInMemoryStorage(),
        }),
      ],
      controllers: [ProxyTestController],
      providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
    }).compile();

    const app: INestApplication<Server> = moduleRef.createNestApplication();
    configureApp(app, { trustProxy: 'loopback' });
    await app.init();

    try {
      await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('X-Forwarded-For', '203.0.113.10')
        .expect(200)
        .expect({ ip: '203.0.113.10' });

      await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('X-Forwarded-For', '203.0.113.10')
        .expect(200);

      // Client A exceeds limit -> 429 with usable Retry-After header, CORS exposure, and JSON retryAfterSeconds
      const throttled = await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('Origin', 'http://localhost:5173')
        .set('X-Forwarded-For', '203.0.113.10')
        .expect(429);
      const retryAfter = Number(throttled.headers['retry-after']);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(throttled.headers['access-control-expose-headers']).toContain(
        'Retry-After',
      );
      expect(throttled.body).toEqual({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: expect.stringContaining(`${retryAfter}`),
          retryAfterSeconds: retryAfter,
          details: [],
        },
      });

      // Client B remains unaffected -> 200
      await request(app.getHttpServer())
        .get('/v1/proxy-test/ip')
        .set('X-Forwarded-For', '198.51.100.20')
        .expect(200)
        .expect({ ip: '198.51.100.20' });
    } finally {
      await app.close();
    }
  });

  it('throttles unauthenticated 401 floods when AppThrottlerGuard runs before auth guard', async () => {
    class RejectAuthGuard implements CanActivate {
      canActivate(): boolean {
        throw new UnauthorizedException('Unauthorized');
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 2 }],
          storage: createInMemoryStorage(),
        }),
      ],
      controllers: [ProxyTestController],
      providers: [
        { provide: APP_GUARD, useClass: AppThrottlerGuard },
        { provide: APP_GUARD, useClass: RejectAuthGuard },
      ],
    }).compile();

    const app: INestApplication<Server> = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();

    try {
      await request(app.getHttpServer()).get('/v1/proxy-test/ip').expect(401);
      await request(app.getHttpServer()).get('/v1/proxy-test/ip').expect(401);
      await request(app.getHttpServer()).get('/v1/proxy-test/ip').expect(429);
    } finally {
      await app.close();
    }
  });
});
