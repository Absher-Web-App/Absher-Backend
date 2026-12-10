import { envValidationSchema } from '../config/env.validation.js';
import { offersPaymentsConfig } from './offers-payments.config.js';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/core_db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'test-jwt-secret-key-minimum-16-chars',
  INTERNAL_API_KEY: 'test-internal-api-key-minimum-16-chars',
};

describe('offersPaymentsConfig & DEMO_SKIP_PAYMENT_HOLD validation', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('skips payment hold in non-production when PAYMENTS_SERVICE_URL is unset', () => {
    const result = envValidationSchema.validate({
      ...BASE_ENV,
      NODE_ENV: 'development',
    });
    expect(result.error).toBeUndefined();

    process.env.NODE_ENV = 'development';
    delete process.env.PAYMENTS_SERVICE_URL;
    delete process.env.DEMO_SKIP_PAYMENT_HOLD;

    expect(offersPaymentsConfig()).toEqual({
      isProduction: false,
      paymentsServiceUrl: 'http://localhost:3002',
      internalApiKey: '',
      skipPaymentHold: true,
    });
  });

  it('calls payments service in non-production when PAYMENTS_SERVICE_URL is set', () => {
    const result = envValidationSchema.validate({
      ...BASE_ENV,
      NODE_ENV: 'development',
      PAYMENTS_SERVICE_URL: 'http://payments:3002/',
    });
    expect(result.error).toBeUndefined();

    process.env.NODE_ENV = 'development';
    process.env.PAYMENTS_SERVICE_URL = 'http://payments:3002/';
    delete process.env.DEMO_SKIP_PAYMENT_HOLD;

    expect(offersPaymentsConfig()).toEqual({
      isProduction: false,
      paymentsServiceUrl: 'http://payments:3002',
      internalApiKey: '',
      skipPaymentHold: false,
    });
  });

  it('respects explicit DEMO_SKIP_PAYMENT_HOLD=true and false in non-production', () => {
    process.env.NODE_ENV = 'development';
    process.env.PAYMENTS_SERVICE_URL = 'http://localhost:3002';
    process.env.DEMO_SKIP_PAYMENT_HOLD = 'true';
    expect(offersPaymentsConfig().skipPaymentHold).toBe(true);

    delete process.env.PAYMENTS_SERVICE_URL;
    process.env.DEMO_SKIP_PAYMENT_HOLD = 'false';
    expect(offersPaymentsConfig().skipPaymentHold).toBe(false);
  });

  it('forbids non-empty DEMO_SKIP_PAYMENT_HOLD in production', () => {
    for (const val of ['true', 'false']) {
      const result = envValidationSchema.validate({
        ...BASE_ENV,
        NODE_ENV: 'production',
        DEMO_SKIP_PAYMENT_HOLD: val,
      });
      expect(result.error).toBeDefined();

      process.env.NODE_ENV = 'production';
      process.env.DEMO_SKIP_PAYMENT_HOLD = val;
      expect(() => offersPaymentsConfig()).toThrow(
        'DEMO_SKIP_PAYMENT_HOLD is forbidden in production',
      );
    }
  });

  it('never skips payment hold in production even when PAYMENTS_SERVICE_URL is unset', () => {
    const result = envValidationSchema.validate({
      ...BASE_ENV,
      NODE_ENV: 'production',
    });
    expect(result.error).toBeUndefined();

    process.env.NODE_ENV = 'production';
    delete process.env.PAYMENTS_SERVICE_URL;
    delete process.env.DEMO_SKIP_PAYMENT_HOLD;

    const cfg = offersPaymentsConfig();
    expect(cfg.isProduction).toBe(true);
    expect(cfg.skipPaymentHold).toBe(false);
  });
});
