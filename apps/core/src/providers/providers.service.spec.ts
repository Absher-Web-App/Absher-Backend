import { ConflictException, NotFoundException } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { uploadConfig } from '../config/upload.config.js';
import { ProviderProfile } from './entities/provider-profile.entity.js';
import { ProvidersService } from './providers.service.js';

describe('ProvidersService (unit)', () => {
  const userId = '22222222-2222-4222-8222-222222222204';
  const submissionA = '44444444-4444-4444-8444-444444444401';
  const submissionB = '44444444-4444-4444-8444-444444444402';
  const submittedAt = new Date('2026-12-01T10:00:00.000Z');
  const updatedAt = new Date('2026-12-02T12:00:00.000Z');

  const queryBuilder = {
    innerJoinAndSelect: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    addOrderBy: vi.fn(),
    skip: vi.fn(),
    take: vi.fn(),
    getManyAndCount: vi.fn(),
  };

  const txRepo = {
    findOne: vi.fn(),
    update: vi.fn(),
  };

  const profilesRepo = {
    findOne: vi.fn(),
    findOneBy: vi.fn(),
    createQueryBuilder: vi.fn(() => queryBuilder),
    manager: {
      transaction: vi.fn(
        async (
          fn: (manager: { getRepository: () => typeof txRepo }) => unknown,
        ) => fn({ getRepository: () => txRepo }),
      ),
    },
  };

  const notificationsQueue = { add: vi.fn() };

  let service: ProvidersService;

  const buildProfile = (
    overrides: Partial<ProviderProfile> = {},
  ): ProviderProfile =>
    ({
      id: '33333333-3333-4333-8333-333333333302',
      userId,
      bio: 'Bio',
      verificationStatus: 'pending',
      idDocumentUrl: 'doc-a.png',
      submissionId: submissionA,
      submittedAt,
      verificationRejectionReason: null,
      avgRating: '0.00',
      completedJobsCount: 0,
      updatedAt,
      user: {
        id: userId,
        fullName: 'Khalid Al-Otaibi',
        email: 'provider@example.test',
        phone: '+963900000004',
        city: 'Damascus',
      } as ProviderProfile['user'],
      ...overrides,
    }) as ProviderProfile;

  beforeEach(async () => {
    vi.clearAllMocks();
    queryBuilder.innerJoinAndSelect.mockReturnValue(queryBuilder);
    queryBuilder.where.mockReturnValue(queryBuilder);
    queryBuilder.orderBy.mockReturnValue(queryBuilder);
    queryBuilder.addOrderBy.mockReturnValue(queryBuilder);
    queryBuilder.skip.mockReturnValue(queryBuilder);
    queryBuilder.take.mockReturnValue(queryBuilder);
    queryBuilder.getManyAndCount.mockResolvedValue([[], 0]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        ProvidersService,
        {
          provide: getRepositoryToken(ProviderProfile),
          useValue: profilesRepo,
        },
        {
          provide: uploadConfig.KEY,
          useValue: {
            verificationDir: 'unused',
            maxFileSizeBytes: 5 * 1024 * 1024,
          },
        },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: notificationsQueue,
        },
      ],
    }).compile();

    service = moduleRef.get(ProvidersService);
  });

  it('orders verification queue by submittedAt ASC NULLS LAST for oldest and DESC NULLS LAST for newest', async () => {
    const profile = buildProfile();
    queryBuilder.getManyAndCount.mockResolvedValue([[profile], 1]);

    const oldest = await service.listVerifications({
      status: 'pending',
      sort: 'oldest',
      page: 1,
      limit: 20,
    });
    expect(queryBuilder.orderBy).toHaveBeenCalledWith(
      'profile.submittedAt',
      'ASC',
      'NULLS LAST',
    );
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('profile.id', 'ASC');
    expect(oldest.data[0]).toMatchObject({
      userId,
      submissionId: submissionA,
      submittedAt: submittedAt.toISOString(),
    });

    await service.listVerifications({
      status: 'all',
      sort: 'newest',
      page: 2,
      limit: 10,
    });
    expect(queryBuilder.orderBy).toHaveBeenLastCalledWith(
      'profile.submittedAt',
      'DESC',
      'NULLS LAST',
    );
    expect(queryBuilder.addOrderBy).toHaveBeenLastCalledWith(
      'profile.id',
      'DESC',
    );
    expect(queryBuilder.skip).toHaveBeenLastCalledWith(10);
    expect(queryBuilder.take).toHaveBeenLastCalledWith(10);
  });

  it('returns document key and submissionId only when a document exists', async () => {
    profilesRepo.findOneBy.mockResolvedValueOnce(null);
    expect(await service.getVerificationDocumentInfo(userId)).toBeNull();

    profilesRepo.findOneBy.mockResolvedValueOnce(
      buildProfile({ idDocumentUrl: null, submissionId: null }),
    );
    expect(await service.getVerificationDocumentInfo(userId)).toBeNull();

    profilesRepo.findOneBy.mockResolvedValueOnce(buildProfile());
    expect(await service.getVerificationDocumentInfo(userId)).toEqual({
      key: 'doc-a.png',
      submissionId: submissionA,
    });
  });

  it('rejects review with 404 when provider does not exist', async () => {
    txRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.setVerificationResult(userId, 'verified', undefined, submissionA),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(txRepo.update).not.toHaveBeenCalled();
    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it('rejects review with 409 VERIFICATION_NOT_PENDING when status is not pending', async () => {
    txRepo.findOne.mockResolvedValueOnce(
      buildProfile({ verificationStatus: 'rejected' }),
    );
    await expect(
      service.setVerificationResult(userId, 'verified', undefined, submissionA),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'VERIFICATION_NOT_PENDING' }),
    });
    expect(txRepo.update).not.toHaveBeenCalled();
    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it('rejects review with 409 VERIFICATION_DOCUMENT_STALE when submissionId does not match', async () => {
    txRepo.findOne.mockResolvedValueOnce(
      buildProfile({ submissionId: submissionB }),
    );
    await expect(
      service.setVerificationResult(userId, 'verified', undefined, submissionA),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        code: 'VERIFICATION_DOCUMENT_STALE',
      }),
    });
    expect(txRepo.update).not.toHaveBeenCalled();
    expect(notificationsQueue.add).not.toHaveBeenCalled();
  });

  it('rejects review with 409 VERIFICATION_DOCUMENT_MISSING when document is absent', async () => {
    txRepo.findOne.mockResolvedValueOnce(
      buildProfile({ idDocumentUrl: null, submissionId: null }),
    );
    await expect(
      service.setVerificationResult(userId, 'verified', undefined, submissionA),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(txRepo.update).not.toHaveBeenCalled();
  });

  it('updates verification status when pending and submissionId matches, preserving submissionId and queuing notification', async () => {
    const pendingProfile = buildProfile();
    const verifiedProfile = buildProfile({ verificationStatus: 'verified' });
    txRepo.findOne
      .mockResolvedValueOnce(pendingProfile)
      .mockResolvedValueOnce(verifiedProfile);
    txRepo.update.mockResolvedValueOnce({ affected: 1 });

    const result = await service.setVerificationResult(
      userId,
      'verified',
      undefined,
      submissionA,
    );

    expect(txRepo.update).toHaveBeenCalledWith(
      { userId },
      {
        verificationStatus: 'verified',
        verificationRejectionReason: null,
      },
    );
    expect(result).toMatchObject({
      userId,
      verificationStatus: 'verified',
      submissionId: submissionA,
      submittedAt: submittedAt.toISOString(),
    });
    expect(notificationsQueue.add).toHaveBeenCalledWith(
      'provider.verification_updated',
      expect.objectContaining({
        recipientUserId: userId,
        verificationStatus: 'verified',
      }),
      expect.any(Object),
    );
  });
});
