import { databaseConfig } from './database.config.js';

describe('databaseConfig', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('enables SSL with rejectUnauthorized: true by default in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL =
      'postgresql://user:pass@db.internal:5432/core_db';
    delete process.env.DATABASE_SSL;
    delete process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
    delete process.env.DATABASE_SSL_CA;

    expect(databaseConfig()).toEqual({
      url: 'postgresql://user:pass@db.internal:5432/core_db',
      ssl: true,
      rejectUnauthorized: true,
      ca: undefined,
    });
  });

  it('disables SSL by default outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/core_db';
    delete process.env.DATABASE_SSL;

    expect(databaseConfig().ssl).toBe(false);
  });

  it('parses escaped newlines in DATABASE_SSL_CA', () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_SSL_CA = 'line1\\nline2';

    expect(databaseConfig().ca).toBe('line1\nline2');
  });
});
