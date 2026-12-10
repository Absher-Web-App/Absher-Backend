import Joi from 'joi';
import { DEFAULT_AUTH_THROTTLE } from './auth-throttle.config.js';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().port().default(3001),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  DATABASE_SSL: Joi.boolean().optional(),
  DATABASE_SSL_REJECT_UNAUTHORIZED: Joi.boolean().default(true),
  DATABASE_SSL_CA: Joi.string().optional(),
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .required(),
  REDIS_CACHE_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .allow('')
    .optional(),
  REDIS_QUEUE_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .allow('')
    .optional(),
  REDIS_PUBSUB_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .allow('')
    .optional(),
  JWT_SECRET: Joi.string().min(16).required(),
  JWT_EXPIRES_IN: Joi.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: Joi.number().integer().min(1).max(30).default(7),
  CORS_ORIGINS: Joi.string().default(
    'http://localhost:5173,http://localhost:3000',
  ),
  TRUST_PROXY: Joi.string().invalid('true').default('uniquelocal'),
  AUTH_THROTTLE_REFRESH_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(10_000)
    .default(DEFAULT_AUTH_THROTTLE.refreshLimit),
  AUTH_THROTTLE_REFRESH_TTL_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(3_600_000)
    .default(DEFAULT_AUTH_THROTTLE.refreshTtlMs),
  AUTH_THROTTLE_REFRESH_TOKEN_REPLAY_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.refreshTokenReplayLimit),
  AUTH_THROTTLE_REFRESH_TOKEN_REPLAY_TTL_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(3_600_000)
    .default(DEFAULT_AUTH_THROTTLE.refreshTokenReplayTtlMs),
  AUTH_THROTTLE_LOGIN_IP_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(10_000)
    .default(DEFAULT_AUTH_THROTTLE.loginIpLimit),
  AUTH_THROTTLE_LOGIN_IP_TTL_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(3_600_000)
    .default(DEFAULT_AUTH_THROTTLE.loginIpTtlMs),
  AUTH_THROTTLE_LOGIN_FAILURE_WINDOW_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(86_400_000)
    .default(DEFAULT_AUTH_THROTTLE.loginFailureWindowMs),
  AUTH_THROTTLE_LOGIN_FAILURE_IP_EMAIL_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.loginFailureIpEmailLimit),
  AUTH_THROTTLE_LOGIN_FAILURE_IP_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(10_000)
    .default(DEFAULT_AUTH_THROTTLE.loginFailureIpLimit),
  AUTH_THROTTLE_LOGIN_FAILURE_EMAIL_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.loginFailureEmailLimit),
  AUTH_THROTTLE_REGISTER_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.registerLimit),
  AUTH_THROTTLE_REGISTER_TTL_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(3_600_000)
    .default(DEFAULT_AUTH_THROTTLE.registerTtlMs),
  AUTH_THROTTLE_REGISTER_VERIFY_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.registerVerifyLimit),
  AUTH_THROTTLE_REGISTER_RESEND_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.registerResendLimit),
  AUTH_THROTTLE_REGISTER_OTP_TTL_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(3_600_000)
    .default(DEFAULT_AUTH_THROTTLE.registerOtpTtlMs),
  AUTH_THROTTLE_PASSWORD_FORGOT_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.passwordForgotLimit),
  AUTH_THROTTLE_PASSWORD_VERIFY_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.passwordVerifyLimit),
  AUTH_THROTTLE_PASSWORD_RESET_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(1_000)
    .default(DEFAULT_AUTH_THROTTLE.passwordResetLimit),
  AUTH_THROTTLE_PASSWORD_TTL_MS: Joi.number()
    .integer()
    .min(1_000)
    .max(3_600_000)
    .default(DEFAULT_AUTH_THROTTLE.passwordTtlMs),
  UPLOAD_DIR: Joi.string().default('./uploads/verifications'),
  PAYMENTS_SERVICE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  DEMO_SKIP_PAYMENT_HOLD: Joi.string()
    .allow('')
    .optional()
    .custom((value: string, helpers) => {
      if (!value) return value;
      const root = helpers.state.ancestors[0] as
        { NODE_ENV?: string } | undefined;
      if (root?.NODE_ENV === 'production') {
        return helpers.error('any.invalid');
      }
      if (value !== 'true' && value !== 'false') {
        return helpers.error('any.only', { valids: ['true', 'false'] });
      }
      return value;
    }),
  INTERNAL_API_KEY: Joi.string().min(16).required(),
  PLATFORM_FEE_PERCENT: Joi.number().min(0).max(100).default(10),
  CHAT_UNREAD_NOTIFY_DELAY_MS: Joi.number()
    .integer()
    .min(0)
    .max(300_000)
    .default(5000),
  SEED_DEFAULT_PASSWORD: Joi.string().min(12).optional(),
  DEMO_OTP_CODE: Joi.string()
    .allow('')
    .optional()
    .custom((value: string, helpers) => {
      if (!value) return value;
      const root = helpers.state.ancestors[0] as
        { NODE_ENV?: string } | undefined;
      if (root?.NODE_ENV === 'production') {
        return helpers.error('any.invalid');
      }
      if (!/^\d{6}$/.test(value)) {
        return helpers.error('string.pattern.base');
      }
      return value;
    }),
});
