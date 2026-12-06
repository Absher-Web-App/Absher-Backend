import 'reflect-metadata';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import bcrypt from 'bcrypt';
import { ServiceCategory } from '../categories/entities/service-category.entity.js';
import { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { User } from '../users/entities/user.entity.js';
import { coreDataSource } from './data-source.js';

// Exact 5 services defined in the spec (الفكرة 9.pdf — الخدمات المقدمة)
const SEED_CATEGORIES = [
  {
    id: '11111111-1111-4111-8111-111111111101',
    nameAr: 'غسيل سيارة',
    nameEn: 'Car Wash',
    slug: 'car-wash',
    iconName: 'car',
    isActive: true,
  },
  {
    id: '11111111-1111-4111-8111-111111111102',
    nameAr: 'تسوق',
    nameEn: 'Shopping',
    slug: 'shopping',
    iconName: 'shopping-cart',
    isActive: true,
  },
  {
    id: '11111111-1111-4111-8111-111111111103',
    nameAr: 'توصيل',
    nameEn: 'Delivery',
    slug: 'delivery',
    iconName: 'package',
    isActive: true,
  },
  {
    id: '11111111-1111-4111-8111-111111111104',
    nameAr: 'استلام',
    nameEn: 'Pickup',
    slug: 'pickup',
    iconName: 'package-check',
    isActive: true,
  },
  {
    id: '11111111-1111-4111-8111-111111111105',
    nameAr: 'انتظار',
    nameEn: 'Waiting',
    slug: 'waiting',
    iconName: 'clock',
    isActive: true,
  },
];

const SEED_USER_IDS = {
  admin: '22222222-2222-4222-8222-222222222201',
  client: '22222222-2222-4222-8222-222222222202',
  verifiedProvider: '22222222-2222-4222-8222-222222222203',
  pendingProvider: '22222222-2222-4222-8222-222222222204',
} as const;

const SEED_PROFILE_IDS = {
  verifiedProvider: '33333333-3333-4333-8333-333333333301',
  pendingProvider: '33333333-3333-4333-8333-333333333302',
} as const;

const SEED_PENDING_SUBMISSION_ID = '44444444-4444-4444-8444-444444444401';
const SEED_PENDING_SUBMITTED_AT = new Date('2026-12-01T00:00:00.000Z');

const PENDING_ID_FILENAME = 'seed-pending-provider-id.png';

// Valid 1x1 PNG sample for testing Admin private ID verification document streaming
const SAMPLE_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function seed(): Promise<void> {
  await coreDataSource.initialize();

  try {
    const rawPassword = process.env.SEED_DEFAULT_PASSWORD;
    if (process.env.NODE_ENV === 'production') {
      if (process.env.ALLOW_PRODUCTION_SEED !== 'true') {
        throw new Error(
          'Refusing to run demo seed in production without ALLOW_PRODUCTION_SEED=true',
        );
      }
      if (!rawPassword || rawPassword.length < 12) {
        throw new Error(
          'SEED_DEFAULT_PASSWORD (minimum 12 characters) is required when seeding in production',
        );
      }
    }

    const passwordHash = await bcrypt.hash(rawPassword ?? 'AbsherDemo123!', 10);

    const uploadDir = process.env.UPLOAD_DIR ?? './uploads/verifications';
    await mkdir(uploadDir, { recursive: true });
    await writeFile(join(uploadDir, PENDING_ID_FILENAME), SAMPLE_PNG_BYTES);

    await coreDataSource.transaction(async (manager) => {
      const categoryRepo = manager.getRepository(ServiceCategory);
      const userRepo = manager.getRepository(User);
      const profileRepo = manager.getRepository(ProviderProfile);

      await categoryRepo.upsert(SEED_CATEGORIES, ['slug']);

      await userRepo.upsert(
        [
          {
            id: SEED_USER_IDS.admin,
            fullName: 'Absher Platform Admin',
            email: 'admin@absher.sy',
            phone: '+963900000001',
            passwordHash,
            role: 'admin',
            city: 'Damascus',
            avatarUrl: null,
            isSuspended: false,
          },
          {
            id: SEED_USER_IDS.client,
            fullName: 'Ahmad Al-Mansour',
            email: 'client@absher.sy',
            phone: '+963900000002',
            passwordHash,
            role: 'client',
            city: 'Damascus',
            avatarUrl: null,
            isSuspended: false,
          },
          {
            id: SEED_USER_IDS.verifiedProvider,
            fullName: 'Omar Al-Harbi',
            email: 'provider.verified@absher.sy',
            phone: '+963900000003',
            passwordHash,
            role: 'provider',
            city: 'Damascus',
            avatarUrl: null,
            isSuspended: false,
          },
          {
            id: SEED_USER_IDS.pendingProvider,
            fullName: 'Khalid Al-Otaibi',
            email: 'provider.pending@absher.sy',
            phone: '+963900000004',
            passwordHash,
            role: 'provider',
            city: 'Damascus',
            avatarUrl: null,
            isSuspended: false,
          },
        ],
        ['email'],
      );

      await profileRepo.upsert(
        [
          {
            id: SEED_PROFILE_IDS.verifiedProvider,
            userId: SEED_USER_IDS.verifiedProvider,
            bio: 'Demo verified provider account.',
            verificationStatus: 'verified',
            idDocumentUrl: null,
            submissionId: null,
            submittedAt: null,
            verificationRejectionReason: null,
            avgRating: '4.85',
            completedJobsCount: 12,
          },
          {
            id: SEED_PROFILE_IDS.pendingProvider,
            userId: SEED_USER_IDS.pendingProvider,
            bio: 'Demo pending provider account.',
            verificationStatus: 'pending',
            idDocumentUrl: PENDING_ID_FILENAME,
            submissionId: SEED_PENDING_SUBMISSION_ID,
            submittedAt: SEED_PENDING_SUBMITTED_AT,
            verificationRejectionReason: null,
            avgRating: '0.00',
            completedJobsCount: 0,
          },
        ],
        ['userId'],
      );
    });

    console.log(
      'Core database seeded successfully (5 categories, 4 demo accounts).',
    );
  } finally {
    await coreDataSource.destroy();
  }
}

await seed();
