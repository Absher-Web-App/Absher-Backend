import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import type { Redis } from 'ioredis';
import { REDIS } from './redis.module.js';

const INCREMENT_THROTTLE_SCRIPT = `
local hitKey = KEYS[1]
local blockKey = KEYS[2]
local ttlMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockDurationMs = tonumber(ARGV[3])

local blockedTtlMs = redis.call('PTTL', blockKey)
if blockedTtlMs > 0 then
  return { limit + 1, blockedTtlMs, 1, blockedTtlMs }
end

local totalHits = redis.call('INCR', hitKey)
local pttlMs = redis.call('PTTL', hitKey)
if totalHits == 1 or pttlMs < 0 then
  redis.call('PEXPIRE', hitKey, ttlMs)
  pttlMs = ttlMs
end

local isBlocked = 0
local blockRemainingMs = 0
if totalHits > limit then
  isBlocked = 1
  if blockDurationMs > 0 then
    redis.call('PSETEX', blockKey, blockDurationMs, '1')
    redis.call('DEL', hitKey)
    blockRemainingMs = blockDurationMs
  else
    blockRemainingMs = pttlMs
  end
end

return { totalHits, pttlMs, isBlocked, blockRemainingMs }
`;

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const redisKey = `throttle:${throttlerName}:${key}`;
    const blockKey = `${redisKey}:blocked`;

    try {
      const [totalHits, pttlMs, blockedFlag, blockRemainingMs] =
        (await this.redis.eval(
          INCREMENT_THROTTLE_SCRIPT,
          2,
          redisKey,
          blockKey,
          ttl,
          limit,
          blockDuration,
        )) as [number, number, number, number];

      const isBlocked = blockedFlag === 1;
      const timeToExpire = Math.max(1, Math.ceil(Number(pttlMs) / 1000));
      const timeToBlockExpire = isBlocked
        ? Math.max(1, Math.ceil(Number(blockRemainingMs) / 1000))
        : 0;

      return {
        totalHits: Number(totalHits),
        timeToExpire,
        isBlocked,
        timeToBlockExpire,
      };
    } catch (err) {
      this.logger.warn(
        `Redis throttler unavailable for ${redisKey}: ${(err as Error).message}`,
      );
      throw err;
    }
  }
}
