import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { resolveDatabaseSslConfig } from '../../../../libs/common/src/config-helpers.js';
import { ServiceCategory } from '../categories/entities/service-category.entity.js';
import { Conversation } from '../chat/entities/conversation.entity.js';
import { Message } from '../chat/entities/message.entity.js';
import { Offer } from '../offers/entities/offer.entity.js';
import { PostCancellation } from '../offers/entities/post-cancellation.entity.js';
import { JobPost } from '../posts/entities/job-post.entity.js';
import { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { AdminNote } from '../reviews/entities/admin-note.entity.js';
import { Review } from '../reviews/entities/review.entity.js';
import { User } from '../users/entities/user.entity.js';
import { InitCore1764200000000 } from './migrations/1764200000000-InitCore.js';
import { EnforceCoordinatePair1764200000003 } from './migrations/1764200000003-EnforceCoordinatePair.js';
import { AddChatTables1764200000004 } from './migrations/1764200000004-AddChatTables.js';
import { AddJobPostIdempotency1764200000005 } from './migrations/1764200000005-AddJobPostIdempotency.js';
import { AddVerificationSubmissionVersion1764200000006 } from './migrations/1764200000006-AddVerificationSubmissionVersion.js';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export const coreDataSource = new DataSource({
  type: 'postgres',
  url:
    process.env.DATABASE_URL ??
    'postgresql://absher:absher_dev_pass@localhost:5432/core_db',
  ssl: resolveDatabaseSslConfig(process.env.DATABASE_URL),
  entities: [
    User,
    ServiceCategory,
    ProviderProfile,
    JobPost,
    Offer,
    PostCancellation,
    Review,
    AdminNote,
    Conversation,
    Message,
  ],
  migrations: [
    InitCore1764200000000,
    EnforceCoordinatePair1764200000003,
    AddChatTables1764200000004,
    AddJobPostIdempotency1764200000005,
    AddVerificationSubmissionVersion1764200000006,
  ],
  synchronize: false,
  migrationsRun: false,
});
