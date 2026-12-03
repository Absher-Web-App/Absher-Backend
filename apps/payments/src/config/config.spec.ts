import { databaseConfig } from './database.config.js';
import { envValidationSchema } from './env.validation.js';
import { redisConfig, redisQueueConfig } from './redis.config.js';

describe('Payments config', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('enables SSL with rejectUnauthorized: true by default in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.PAYMENTS_DATABASE_URL =
      'postgresql://user:pass@db.internal:5432/payments_db';
    delete process.env.DATABASE_SSL;
    delete process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
    delete process.env.DATABASE_SSL_CA;

    expect(databaseConfig()).toEqual({
      url: 'postgresql://user:pass@db.internal:5432/payments_db',
      ssl: true,
      rejectUnauthorized: true,
      ca: undefined,
    });
  });

  it('parses escaped newlines in DATABASE_SSL_CA', () => {
    process.env.NODE_ENV = 'production';
    process.env.PAYMENTS_DATABASE_URL =
      'postgresql://user:pass@db.internal:5432/payments_db';
    process.env.DATABASE_SSL_CA = 'cert-header\\ncert-body';

    expect(databaseConfig().ca).toBe('cert-header\ncert-body');
  });

  it('percent-decodes username and password and sets tls on rediss://', () => {
    process.env.REDIS_URL =
      'rediss://pay%40user:s%40cret%231@redis.internal:6380/3';

    expect(redisConfig()).toEqual({
      url: 'rediss://pay%40user:s%40cret%231@redis.internal:6380/3',
      host: 'redis.internal',
      port: 6380,
      username: 'pay@user',
      password: 's@cret#1',
      db: 3,
      tls: {},
    });
  });

  it('accepts optional SSL env keys in payments envValidationSchema', () => {
    const { error, value } = envValidationSchema.validate({
      PAYMENTS_DATABASE_URL:
        'postgresql://user:pass@db.internal:5432/payments_db',
      REDIS_URL: 'redis://localhost:6379',
      JWT_SECRET: '0123456789abcdef',
      INTERNAL_API_KEY: '0123456789abcdef',
      DATABASE_SSL: true,
      DATABASE_SSL_REJECT_UNAUTHORIZED: true,
      DATABASE_SSL_CA: 'pem',
    });

    expect(error).toBeUndefined();
    expect(value.DATABASE_SSL).toBe(true);
    expect(value.DATABASE_SSL_REJECT_UNAUTHORIZED).toBe(true);
    expect(value.DATABASE_SSL_CA).toBe('pem');
  });

  it('supports REDIS_QUEUE_URL and REDIS_CACHE_URL overrides with REDIS_URL fallback', () => {
    process.env.REDIS_URL = 'redis://shared:6379/0';
    delete process.env.REDIS_CACHE_URL;
    delete process.env.REDIS_QUEUE_URL;

    expect(redisConfig().host).toBe('shared');
    expect(redisQueueConfig().host).toBe('shared');

    process.env.REDIS_CACHE_URL = 'redis://cache-only:6380/0';
    process.env.REDIS_QUEUE_URL = 'redis://queue-only:6381/0';

    expect(redisConfig()).toMatchObject({ host: 'cache-only', port: 6380 });
    expect(redisQueueConfig()).toMatchObject({
      host: 'queue-only',
      port: 6381,
    });
  });
});
