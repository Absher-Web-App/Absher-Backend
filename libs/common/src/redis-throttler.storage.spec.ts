import type { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

function createMockRedis() {
  return {
    eval: vi.fn(),
  };
}

describe('RedisThrottlerStorage', () => {
  it('sets TTL atomically via Lua on first hit and returns unblocked record', async () => {
    const redis = createMockRedis();
    redis.eval.mockResolvedValueOnce([1, 60_000, 0, 0]);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment('key1', 60_000, 5, 0, 'default');

    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('INCR', hitKey)"),
      2,
      'throttle:default:key1',
      'throttle:default:key1:blocked',
      60_000,
      5,
      0,
    );
    expect(result).toEqual({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('uses remaining window TTL when blocked with blockDuration=0 (no extra lockout)', async () => {
    const redis = createMockRedis();
    redis.eval.mockResolvedValueOnce([6, 4_200, 1, 4_200]);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment('key1', 60_000, 5, 0, 'default');

    expect(result).toEqual({
      totalHits: 6,
      timeToExpire: 5,
      isBlocked: true,
      timeToBlockExpire: 5,
    });
  });

  it('returns blockDuration expiry when blocked with explicit blockDuration > 0', async () => {
    const redis = createMockRedis();
    redis.eval.mockResolvedValueOnce([6, 50_000, 1, 10_000]);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment(
      'key1',
      60_000,
      5,
      10_000,
      'default',
    );

    expect(result).toEqual({
      totalHits: 6,
      timeToExpire: 50,
      isBlocked: true,
      timeToBlockExpire: 10,
    });
  });

  it('clamps sub-second or zero remaining TTLs to at least 1 second', async () => {
    const redis = createMockRedis();
    redis.eval.mockResolvedValueOnce([6, 0, 1, 0]);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment('key1', 60_000, 5, 0, 'default');

    expect(result).toEqual({
      totalHits: 6,
      timeToExpire: 1,
      isBlocked: true,
      timeToBlockExpire: 1,
    });
  });

  it('rethrows Redis errors so the guard can decide fail-open vs fail-closed', async () => {
    const redis = createMockRedis();
    redis.eval.mockRejectedValueOnce(new Error('Stream is not writeable'));

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);

    await expect(
      storage.increment('key1', 60_000, 5, 0, 'default'),
    ).rejects.toThrow('Stream is not writeable');
  });
});
