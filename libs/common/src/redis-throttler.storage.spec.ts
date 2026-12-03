import type { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

function createMockRedis() {
  return {
    pttl: vi.fn(),
    incr: vi.fn(),
    pexpire: vi.fn(),
    psetex: vi.fn(),
    del: vi.fn(),
  };
}

describe('RedisThrottlerStorage', () => {
  it('sets TTL on first hit and returns unblocked record', async () => {
    const redis = createMockRedis();
    redis.pttl.mockResolvedValueOnce(-2).mockResolvedValueOnce(-1);
    redis.incr.mockResolvedValueOnce(1);
    redis.pexpire.mockResolvedValueOnce(1);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment(
      'key1',
      60_000,
      5,
      60_000,
      'default',
    );

    expect(redis.pexpire).toHaveBeenCalledWith('throttle:default:key1', 60_000);
    expect(result).toEqual({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('sets blockKey and deletes hit counter when limit is exceeded with blockDuration', async () => {
    const redis = createMockRedis();
    redis.pttl.mockResolvedValueOnce(-2).mockResolvedValueOnce(50_000);
    redis.incr.mockResolvedValueOnce(6);
    redis.psetex.mockResolvedValueOnce('OK');
    redis.del.mockResolvedValueOnce(1);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment(
      'key1',
      60_000,
      5,
      10_000,
      'default',
    );

    expect(redis.psetex).toHaveBeenCalledWith(
      'throttle:default:key1:blocked',
      10_000,
      '1',
    );
    expect(redis.del).toHaveBeenCalledWith('throttle:default:key1');
    expect(result).toEqual({
      totalHits: 6,
      timeToExpire: 50,
      isBlocked: true,
      timeToBlockExpire: 10,
    });
  });

  it('returns active block without incrementing hit counter', async () => {
    const redis = createMockRedis();
    redis.pttl.mockResolvedValueOnce(4_500);

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);
    const result = await storage.increment(
      'key1',
      60_000,
      5,
      10_000,
      'default',
    );

    expect(redis.incr).not.toHaveBeenCalled();
    expect(result).toEqual({
      totalHits: 6,
      timeToExpire: 5,
      isBlocked: true,
      timeToBlockExpire: 5,
    });
  });

  it('rethrows Redis errors so the guard can decide fail-open vs fail-closed', async () => {
    const redis = createMockRedis();
    redis.pttl.mockRejectedValueOnce(new Error('Stream is not writeable'));

    const storage = new RedisThrottlerStorage(redis as unknown as Redis);

    await expect(
      storage.increment('key1', 60_000, 5, 60_000, 'default'),
    ).rejects.toThrow('Stream is not writeable');
  });
});
