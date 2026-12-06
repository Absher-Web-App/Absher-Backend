import Joi from 'joi';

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
  UPLOAD_DIR: Joi.string().default('./uploads/verifications'),
  PAYMENTS_SERVICE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:3002'),
  INTERNAL_API_KEY: Joi.string().min(16).required(),
  PLATFORM_FEE_PERCENT: Joi.number().min(0).max(100).default(10),
  CHAT_UNREAD_NOTIFY_DELAY_MS: Joi.number()
    .integer()
    .min(0)
    .max(300_000)
    .default(5000),
  SEED_DEFAULT_PASSWORD: Joi.string().min(12).optional(),
});
