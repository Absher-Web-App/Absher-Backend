import { redisConfig } from './redis.config.js';

describe('redisConfig', () => {
  const originalUrl = process.env.REDIS_URL;

  afterEach(() => {
    if (originalUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalUrl;
    }
  });

  it('percent-decodes username and password and enables TLS on rediss://', () => {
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
    process.env.REDIS_URL = 'redis://localhost:6379/0';

    expect(redisConfig().tls).toBeUndefined();
  });
});
