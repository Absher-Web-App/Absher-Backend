import type { Redis } from 'ioredis';
import { RedisModule } from './redis.module.js';

describe('RedisModule shutdown', () => {
  it('calls quit() when Redis status is ready', async () => {
    const redis = {
      status: 'ready',
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn(),
    };
    const mod = new RedisModule(redis as unknown as Redis);

    await mod.onApplicationShutdown();

    expect(redis.quit).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).not.toHaveBeenCalled();
  });

  it('calls disconnect() instead of quit() when Redis is still connecting', async () => {
    const redis = {
      status: 'connect',
      quit: vi.fn(),
      disconnect: vi.fn(),
    };
    const mod = new RedisModule(redis as unknown as Redis);

    await mod.onApplicationShutdown();

    expect(redis.quit).not.toHaveBeenCalled();
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });

  it('falls back to disconnect() if quit() rejects mid-shutdown', async () => {
    const redis = {
      status: 'ready',
      quit: vi.fn().mockRejectedValue(new Error('Connection closed')),
      disconnect: vi.fn(),
    };
    const mod = new RedisModule(redis as unknown as Redis);

    await mod.onApplicationShutdown();

    expect(redis.quit).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });
});
