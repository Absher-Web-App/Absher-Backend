import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import {
  HealthCheckService,
  HealthIndicatorService,
  TerminusModule,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp, REDIS } from '@absher/common';
import { HealthController } from './health.controller.js';

describe('Payments HealthController', () => {
  let controller: HealthController;
  const mockDb = { pingCheck: vi.fn() };
  const mockRedis = { ping: vi.fn() };
  const mockHealthCheckService = {
    check: vi.fn(async (indicators: Array<() => Promise<unknown>>) => {
      const results = await Promise.all(indicators.map((fn) => fn()));
      return { status: 'ok', details: results };
    }),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: HealthCheckService, useValue: mockHealthCheckService },
        { provide: TypeOrmHealthIndicator, useValue: mockDb },
        HealthIndicatorService,
        { provide: REDIS, useValue: mockRedis },
      ],
    }).compile();

    controller = moduleRef.get(HealthController);
  });

  it('returns { status: "ok" } on /live without touching DB or Redis', () => {
    expect(controller.getLive()).toEqual({ status: 'ok' });
    expect(mockDb.pingCheck).not.toHaveBeenCalled();
    expect(mockRedis.ping).not.toHaveBeenCalled();
  });

  it('checks Postgres and Redis on /health readiness probe', async () => {
    mockDb.pingCheck.mockResolvedValue({ database: { status: 'up' } });
    mockRedis.ping.mockResolvedValue('PONG');

    const result = await controller.getReady();

    expect(mockDb.pingCheck).toHaveBeenCalledWith('database');
    expect(mockRedis.ping).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('ok');
  });
});

describe('Payments readiness over HTTP (real health executor)', () => {
  let app: INestApplication<Server>;
  const ping = vi.fn();

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule.forRoot({ logger: false })],
      controllers: [HealthController],
      providers: [{ provide: REDIS, useValue: { ping } }],
    })
      .overrideProvider(TypeOrmHealthIndicator)
      .useValue({
        pingCheck: vi.fn().mockResolvedValue({ database: { status: 'up' } }),
      })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 503 when the Redis ping fails or is unexpected', async () => {
    ping.mockRejectedValueOnce(new Error('Connection is closed.'));
    const failed = await request(app.getHttpServer())
      .get('/v1/health')
      .expect(503);
    expect(failed.body.error.code).toBe('SERVICE_UNAVAILABLE');

    ping.mockResolvedValueOnce('LOADING');
    await request(app.getHttpServer()).get('/v1/health').expect(503);
  });

  it('returns 200 when Redis responds', async () => {
    ping.mockResolvedValueOnce('PONG');
    const ready = await request(app.getHttpServer())
      .get('/v1/health')
      .expect(200);
    expect(ready.body.details.redis.status).toBe('up');
  });
});
