import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { resolveDatabaseSslConfig } from '../../../../libs/common/src/config-helpers.js';
import { Payment } from '../entities/payment.entity.js';
import { InitPayments1764300000000 } from './migrations/1764300000000-InitPayments.js';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export const paymentsDataSource = new DataSource({
  type: 'postgres',
  url:
    process.env.PAYMENTS_DATABASE_URL ??
    'postgresql://absher:absher_dev_pass@localhost:5432/payments_db',
  ssl: resolveDatabaseSslConfig(process.env.PAYMENTS_DATABASE_URL),
  entities: [Payment],
  migrations: [InitPayments1764300000000],
  synchronize: false,
  migrationsRun: false,
});
