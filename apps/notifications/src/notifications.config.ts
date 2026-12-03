import { nonEmptyEnv, resolveDatabaseSslConfig } from '@absher/common';
import { registerAs } from '@nestjs/config';
import Joi from 'joi';

export type MailMode = 'auto' | 'mailpit' | 'smtp';

export const notificationsEnv = Joi.object({
  NOTIFICATIONS_PORT: Joi.number().port().default(3003),
  NOTIFICATIONS_DATABASE_URL: Joi.string()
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
  MAIL_MODE: Joi.string().valid('auto', 'mailpit', 'smtp').default('auto'),
  MAILPIT_HOST: Joi.string().allow('').optional(),
  MAILPIT_PORT: Joi.number().port().optional(),
  SMTP_HOST: Joi.string().required(),
  SMTP_PORT: Joi.number().port().default(1025),
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASS: Joi.string().allow('').optional(),
  MAIL_FROM: Joi.string().required(),
  CORS_ORIGINS: Joi.string().default(
    'http://localhost:5173,http://localhost:3000',
  ),
});

export const notificationsConfig = registerAs('notifications', () => ({
  dbUrl: process.env.NOTIFICATIONS_DATABASE_URL!,
  ssl: resolveDatabaseSslConfig(process.env.NOTIFICATIONS_DATABASE_URL),
  jwtSecret: process.env.JWT_SECRET!,
  redisUrl: nonEmptyEnv(process.env.REDIS_CACHE_URL) ?? process.env.REDIS_URL!,
  redisQueueUrl:
    nonEmptyEnv(process.env.REDIS_QUEUE_URL) ?? process.env.REDIS_URL!,
  redisPubsubUrl:
    nonEmptyEnv(process.env.REDIS_PUBSUB_URL) ?? process.env.REDIS_URL!,
}));

export const smtpConfig = registerAs('smtp', () => {
  const isProduction = process.env.NODE_ENV === 'production';
  const rawMode = (process.env.MAIL_MODE ?? 'auto').toLowerCase();
  const mode: MailMode = isProduction
    ? 'smtp'
    : rawMode === 'mailpit' || rawMode === 'smtp'
      ? rawMode
      : 'auto';
  const host = process.env.SMTP_HOST!;
  const port = Number(process.env.SMTP_PORT ?? 1025);
  const user = process.env.SMTP_USER;
  const hasAuth = Boolean(user);

  return {
    isProduction,
    mode,
    host,
    port,
    user,
    password: process.env.SMTP_PASS,
    from: process.env.MAIL_FROM!,
    mailpitHost: process.env.MAILPIT_HOST || (hasAuth ? 'localhost' : host),
    mailpitPort: Number(process.env.MAILPIT_PORT || (hasAuth ? 1025 : port)),
  };
});
