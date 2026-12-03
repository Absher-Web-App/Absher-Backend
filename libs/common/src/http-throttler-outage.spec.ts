import { Controller, Get, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule, type ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import type { Server } from 'node:http';
import {
  AppThrottlerGuard,
  configureApp,
  ThrottleFailClosed,
} from '@absher/common';

@Controller('test-throttle')
class TestThrottleController {
  @Get('public-read')
  getPublicRead() {
    return { ok: true };
  }

  @ThrottleFailClosed()
  @Get('protected-write')
  getProtectedWrite() {
    return { ok: true };
  }
}

describe('HTTP Redis-outage throttling behavior', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    const failingStorage: ThrottlerStorage = {
      increment: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: [{ name: 'default', ttl: 60_000, limit: 10 }],
          storage: failingStorage,
        }),
      ],
      controllers: [TestThrottleController],
      providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('fails open with 200 on normal read routes during Redis outage', async () => {
    await request(app.getHttpServer())
      .get('/v1/test-throttle/public-read')
      .expect(200)
      .expect({ ok: true });
  });

  it('fails closed with 503 SERVICE_UNAVAILABLE on @ThrottleFailClosed() routes during Redis outage', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/test-throttle/protected-write')
      .expect(503);

    expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });
});
