import { registerAs } from '@nestjs/config';

export const databaseConfig = registerAs('database', () => {
  const ssl =
    process.env.DATABASE_SSL !== undefined
      ? process.env.DATABASE_SSL === 'true'
      : process.env.NODE_ENV === 'production';

  return {
    url: process.env.DATABASE_URL ?? '',
    ssl,
    rejectUnauthorized:
      process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
    ca: process.env.DATABASE_SSL_CA
      ? process.env.DATABASE_SSL_CA.replace(/\\n/g, '\n')
      : undefined,
  };
});
