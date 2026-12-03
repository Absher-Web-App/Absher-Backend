import {
  redisConfig,
  redisPubsubConfig,
  redisQueueConfig,
} from './redis.config.js';

describe('redisConfig (role-separated URLs with REDIS_URL fallback)', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('percent-decodes username and password and enables TLS on rediss://', () => {
    delete process.env.REDIS_CACHE_URL;
    process.env.REDIS_URL =
      'rediss://absher%40user:p%40ss%3A123%2F@redis.internal:6380/2';

    const cfg = redisConfig();

    expect(cfg).toEqual({
      url: 'rediss://absher%40user:p%40ss%3A123%2F@redis.internal:6380/2',
      host: 'redis.internal',
      port: 6380,
      username: 'absher@user',
      password: 'p@ss:123/',
      db: 2,
      tls: {},
    });
  });

  it('omits tls on plaintext redis:// URLs', () => {
    delete process.env.REDIS_CACHE_URL;
    process.env.REDIS_URL = 'redis://localhost:6379/0';

    expect(redisConfig().tls).toBeUndefined();
  });

  it('falls back to REDIS_URL when role-specific env vars are unset or blank, and overrides each role independently when set', () => {
    process.env.REDIS_URL = 'redis://shared-redis:6379/0';
    process.env.REDIS_CACHE_URL = '   ';
    delete process.env.REDIS_QUEUE_URL;
    delete process.env.REDIS_PUBSUB_URL;

    expect(redisConfig().host).toBe('shared-redis');
    expect(redisQueueConfig().host).toBe('shared-redis');
    expect(redisPubsubConfig().host).toBe('shared-redis');

    process.env.REDIS_CACHE_URL = 'redis://cache-redis:6381/0';
    process.env.REDIS_QUEUE_URL = 'rediss://queue-redis:6382/0';
    process.env.REDIS_PUBSUB_URL = 'redis://pubsub-redis:6383/0';

    expect(redisConfig()).toMatchObject({ host: 'cache-redis', port: 6381 });
    expect(redisQueueConfig()).toMatchObject({
      host: 'queue-redis',
      port: 6382,
      tls: {},
    });
    expect(redisPubsubConfig()).toMatchObject({
      host: 'pubsub-redis',
      port: 6383,
    });
  });
});
