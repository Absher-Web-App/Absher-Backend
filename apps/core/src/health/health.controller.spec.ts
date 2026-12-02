import {
  HealthCheckService,
  HealthIndicatorService,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { Test } from '@nestjs/testing';
import { REDIS } from '@absher/common';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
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

  it('reports Redis as down when ping returns non-PONG', async () => {
    mockDb.pingCheck.mockResolvedValue({ database: { status: 'up' } });
    mockRedis.ping.mockResolvedValue('LOADING');

    await expect(controller.getReady()).resolves.toMatchObject({
      status: 'ok',
      details: expect.arrayContaining([{ redis: { status: 'down' } }]),
    });
  });

  it('reports Redis as down when ping rejects', async () => {
    mockDb.pingCheck.mockResolvedValue({ database: { status: 'up' } });
    mockRedis.ping.mockRejectedValue(new Error('Redis connection refused'));

    await expect(controller.getReady()).resolves.toMatchObject({
      status: 'ok',
      details: expect.arrayContaining([{ redis: { status: 'down' } }]),
    });
  });

  it('fails readiness when database pingCheck rejects', async () => {
    mockDb.pingCheck.mockRejectedValue(new Error('DB connection lost'));
    mockRedis.ping.mockResolvedValue('PONG');

    await expect(controller.getReady()).rejects.toThrow('DB connection lost');
  });
});
