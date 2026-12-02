import { resolveDatabaseSslConfig } from '@absher/common';
import { registerAs } from '@nestjs/config';
import Joi from 'joi';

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
  JWT_SECRET: Joi.string().min(16).required(),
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
  redisUrl: process.env.REDIS_URL!,
}));

export const smtpConfig = registerAs('smtp', () => ({
  isProduction: process.env.NODE_ENV === 'production',
  host: process.env.SMTP_HOST!,
  port: Number(process.env.SMTP_PORT ?? 1025),
  user: process.env.SMTP_USER,
  password: process.env.SMTP_PASS,
  from: process.env.MAIL_FROM!,
}));
