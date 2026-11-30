import { registerAs } from '@nestjs/config';

export const databaseConfig = registerAs('database', () => ({
  url: process.env.PAYMENTS_DATABASE_URL ?? '',
  ssl: process.env.NODE_ENV === 'production',
}));
