import { databaseConfig } from './database.config.js';
import { envValidationSchema } from './env.validation.js';
import { redisConfig } from './redis.config.js';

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
});
