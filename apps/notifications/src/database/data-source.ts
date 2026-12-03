import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { resolveDatabaseSslConfig } from '../../../../libs/common/src/config-helpers.js';
import { Notification } from '../entities/notification.entity.js';
import { InitNotifications1764200000001 } from './migrations/1764200000001-InitNotifications.js';
import { AddChatNotificationType1764200000002 } from './migrations/1764200000002-AddChatNotificationType.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const url = process.env.NOTIFICATIONS_DATABASE_URL;
if (!url)
  throw new Error(
    'NOTIFICATIONS_DATABASE_URL is required to migrate notifications',
  );

export const notificationsDataSource = new DataSource({
  type: 'postgres',
  url,
  ssl: resolveDatabaseSslConfig(url),
  entities: [Notification],
  migrations: [
    InitNotifications1764200000001,
    AddChatNotificationType1764200000002,
  ],
  synchronize: false,
  migrationsRun: false,
});
