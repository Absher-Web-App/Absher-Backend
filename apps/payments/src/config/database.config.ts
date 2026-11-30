import { registerAs } from '@nestjs/config';
import { parseDatabaseConfig } from '@absher/common';

export const databaseConfig = registerAs('database', () =>
  parseDatabaseConfig('PAYMENTS_DATABASE_URL'),
);
