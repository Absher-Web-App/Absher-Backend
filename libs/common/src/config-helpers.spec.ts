import { resolveDatabaseSslConfig } from './config-helpers.js';

describe('resolveDatabaseSslConfig', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_SSL', undefined);
    vi.stubEnv('DATABASE_SSL_REJECT_UNAUTHORIZED', undefined);
    vi.stubEnv('DATABASE_SSL_CA', undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([undefined, 'true', 'True', 'TRUE', ' true '])(
    'uses verified TLS in production when DATABASE_SSL is %j',
    (value) => {
      vi.stubEnv('DATABASE_SSL', value);
      expect(resolveDatabaseSslConfig()).toEqual({ rejectUnauthorized: true });
    },
  );

  it.each(['DATABASE_SSL', 'DATABASE_SSL_REJECT_UNAUTHORIZED'])(
    'rejects any casing of %s=false in production',
    (key) => {
      for (const value of ['false', 'False', 'FALSE', ' false ']) {
        vi.stubEnv(key, value);
        expect(() => resolveDatabaseSslConfig()).toThrow(
          'Production databases require verified TLS',
        );
      }
    },
  );

  it.each(['DATABASE_SSL', 'DATABASE_SSL_REJECT_UNAUTHORIZED'])(
    'rejects unknown %s values in every environment',
    (key) => {
      for (const nodeEnv of ['production', 'development']) {
        vi.stubEnv('NODE_ENV', nodeEnv);
        for (const value of ['', '1', '0', 'require', 'yes']) {
          vi.stubEnv(key, value);
          expect(() => resolveDatabaseSslConfig()).toThrow(
            `${key} must be true or false`,
          );
        }
      }
    },
  );

  it('honors explicit settings outside production', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(resolveDatabaseSslConfig()).toBe(false);
    vi.stubEnv('DATABASE_SSL', 'TRUE');
    vi.stubEnv('DATABASE_SSL_REJECT_UNAUTHORIZED', 'False');
    expect(resolveDatabaseSslConfig()).toEqual({ rejectUnauthorized: false });
  });
});
