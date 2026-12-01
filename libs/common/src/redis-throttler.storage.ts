import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import type { Redis } from 'ioredis';
import { REDIS } from './redis.module.js';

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
      const blockedTtlMs = await this.redis.pttl(blockKey);
      if (blockedTtlMs > 0) {
        return {
          totalHits: limit + 1,
          timeToExpire: Math.ceil(blockedTtlMs / 1000),
          isBlocked: true,
          timeToBlockExpire: Math.ceil(blockedTtlMs / 1000),
        };
      }

      const totalHits = await this.redis.incr(redisKey);
      let pttlMs = await this.redis.pttl(redisKey);

      if (totalHits === 1 || pttlMs < 0) {
        await this.redis.pexpire(redisKey, ttl);
        pttlMs = ttl;
      }

      const isBlocked = totalHits > limit;
      let timeToBlockExpire = 0;

      if (isBlocked) {
        const effectiveBlockMs = blockDuration > 0 ? blockDuration : pttlMs;
        if (blockDuration > 0) {
          await this.redis.psetex(blockKey, effectiveBlockMs, '1');
          // Clear the hit counter so the next request starts fresh once the block expires
          await this.redis.del(redisKey);
        }
        timeToBlockExpire = Math.ceil(effectiveBlockMs / 1000);
      }

      return {
        totalHits,
        timeToExpire: Math.ceil(pttlMs / 1000),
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
