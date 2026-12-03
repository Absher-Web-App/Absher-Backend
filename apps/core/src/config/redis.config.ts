import { registerAs } from '@nestjs/config';
import { nonEmptyEnv, parseRedisUrl } from '@absher/common';

export const redisConfig = registerAs('redis', () =>
  parseRedisUrl(
    nonEmptyEnv(process.env.REDIS_CACHE_URL) ?? process.env.REDIS_URL,
  ),
);

export const redisQueueConfig = registerAs('redisQueue', () =>
  parseRedisUrl(
    nonEmptyEnv(process.env.REDIS_QUEUE_URL) ?? process.env.REDIS_URL,
  ),
);

export const redisPubsubConfig = registerAs('redisPubsub', () =>
  parseRedisUrl(
    nonEmptyEnv(process.env.REDIS_PUBSUB_URL) ?? process.env.REDIS_URL,
  ),
);
