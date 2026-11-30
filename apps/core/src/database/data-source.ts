import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { ServiceCategory } from '../categories/entities/service-category.entity.js';
import { Offer } from '../offers/entities/offer.entity.js';
import { PostCancellation } from '../offers/entities/post-cancellation.entity.js';
import { JobPost } from '../posts/entities/job-post.entity.js';
import { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { AdminNote } from '../reviews/entities/admin-note.entity.js';
import { Review } from '../reviews/entities/review.entity.js';
import { User } from '../users/entities/user.entity.js';
import { InitCore1764200000000 } from './migrations/1764200000000-InitCore.js';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const sslEnabled =
  process.env.DATABASE_SSL !== undefined
    ? process.env.DATABASE_SSL === 'true'
    : process.env.NODE_ENV === 'production';

export const coreDataSource = new DataSource({
  type: 'postgres',
  url:
    process.env.DATABASE_URL ??
    'postgresql://absher:absher_dev_pass@localhost:5432/core_db',
  ssl: sslEnabled
    ? {
        rejectUnauthorized:
          process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
        ...(process.env.DATABASE_SSL_CA
          ? { ca: process.env.DATABASE_SSL_CA.replace(/\\n/g, '\n') }
          : {}),
      }
    : false,
  entities: [
    User,
    ServiceCategory,
    ProviderProfile,
    JobPost,
    Offer,
    PostCancellation,
    Review,
    AdminNote,
  ],
  migrations: [InitCore1764200000000],
  synchronize: false,
  migrationsRun: false,
});
