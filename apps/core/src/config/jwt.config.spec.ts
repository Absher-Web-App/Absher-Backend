import { envValidationSchema } from './env.validation.js';
import { jwtConfig } from './jwt.config.js';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/core_db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'test-jwt-secret-key-minimum-16-chars',
  INTERNAL_API_KEY: 'test-internal-api-key-minimum-16-chars',
};

describe('jwtConfig & DEMO_OTP_CODE validation', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('allows a 6-digit DEMO_OTP_CODE outside production', () => {
    const result = envValidationSchema.validate({
      ...BASE_ENV,
      NODE_ENV: 'development',
      DEMO_OTP_CODE: '123456',
    });
    expect(result.error).toBeUndefined();

    process.env.NODE_ENV = 'development';
    process.env.DEMO_OTP_CODE = '123456';
    expect(jwtConfig().demoOtpCode).toBe('123456');
  });

  it('rejects non-6-digit DEMO_OTP_CODE values', () => {
    for (const invalid of ['12345', '1234567', 'abcdef']) {
      const result = envValidationSchema.validate({
        ...BASE_ENV,
        NODE_ENV: 'development',
        DEMO_OTP_CODE: invalid,
      });
      expect(result.error).toBeDefined();
    }
  });

  it('forbids non-empty DEMO_OTP_CODE in production', () => {
    const result = envValidationSchema.validate({
      ...BASE_ENV,
      NODE_ENV: 'production',
      DEMO_OTP_CODE: '123456',
    });
    expect(result.error).toBeDefined();

    process.env.NODE_ENV = 'production';
    process.env.DEMO_OTP_CODE = '123456';
    expect(() => jwtConfig()).toThrow(
      'DEMO_OTP_CODE is forbidden in production',
    );
  });

  it('allows omitted or empty DEMO_OTP_CODE in production', () => {
    for (const value of [undefined, '']) {
      const result = envValidationSchema.validate({
        ...BASE_ENV,
        NODE_ENV: 'production',
        ...(value === undefined ? {} : { DEMO_OTP_CODE: value }),
      });
      expect(result.error).toBeUndefined();
    }

    process.env.NODE_ENV = 'production';
    delete process.env.DEMO_OTP_CODE;
    expect(jwtConfig().demoOtpCode).toBeUndefined();
  });
});
