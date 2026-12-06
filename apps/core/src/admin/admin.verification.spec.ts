import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CategoriesService } from '../categories/categories.service.js';
import { ChatService } from '../chat/chat.service.js';
import { uploadConfig } from '../config/upload.config.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { UsersService } from '../users/users.service.js';
import { AdminService } from './admin.service.js';

describe('AdminService H2 (mocked ProvidersService)', () => {
  const providers = {
    listVerifications: vi.fn(),
    getVerificationDocumentInfo: vi.fn(),
    setVerificationResult: vi.fn(),
  };
  const userId = '22222222-2222-4222-8222-222222222202';
  const adminId = '22222222-2222-4222-8222-222222222201';
  const submissionId = '44444444-4444-4444-8444-444444444401';
  const updated = {
    userId,
    fullName: 'Provider',
    email: 'provider@example.test',
    phone: '+963900000000',
    city: 'Damascus',
    bio: null,
    verificationStatus: 'verified' as const,
    hasIdDocument: true,
    submissionId,
    submittedAt: '2026-12-01T00:00:00.000Z',
    verificationRejectionReason: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  let service: AdminService;

  beforeEach(async () => {
    vi.clearAllMocks();
    providers.setVerificationResult.mockResolvedValue(updated);
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: PostsService, useValue: {} },
        { provide: ProvidersService, useValue: providers },
        { provide: OffersService, useValue: {} },
        { provide: ReviewsService, useValue: {} },
        { provide: ChatService, useValue: {} },
        { provide: uploadConfig.KEY, useValue: { verificationDir: 'unused' } },
      ],
    }).compile();
    service = moduleRef.get(AdminService);
  });

  afterEach(() => vi.restoreAllMocks());

  it('passes status, sort, and pagination to the owning service and strips extra fields', async () => {
    providers.listVerifications.mockResolvedValue({
      data: [{ ...updated, idDocumentUrl: 'private.png' }],
      total: 1,
      page: 2,
      limit: 5,
    });
    const result = await service.listVerifications({
      status: 'pending',
      sort: 'oldest',
      page: 2,
      limit: 5,
    });
    expect(providers.listVerifications).toHaveBeenCalledWith({
      status: 'pending',
      sort: 'oldest',
      page: 2,
      limit: 5,
    });
    expect(result).toMatchObject({
      total: 1,
      page: 2,
      limit: 5,
      data: [{ submissionId, submittedAt: '2026-12-01T00:00:00.000Z' }],
    });
    expect(result.data[0]).not.toHaveProperty('idDocumentUrl');
  });

  it('rejects missing, stale, or unsafe document keys before accessing a file', async () => {
    providers.getVerificationDocumentInfo.mockResolvedValue(null);
    await expect(
      service.getVerificationDocument(userId),
    ).rejects.toBeInstanceOf(NotFoundException);
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: 'sample.png',
      submissionId,
    });
    await expect(
      service.getVerificationDocument(
        userId,
        '44444444-4444-4444-8444-444444444499',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: '../sample.png',
      submissionId,
    });
    await expect(
      service.getVerificationDocument(userId, submissionId),
    ).rejects.toBeInstanceOf(NotFoundException);
    providers.getVerificationDocumentInfo.mockResolvedValue({
      key: 'sample.svg',
      submissionId,
    });
    await expect(
      service.getVerificationDocument(userId, submissionId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('requires a trimmed rejection reason of at least three characters', async () => {
    await expect(
      service.reviewVerification(userId, {
        submissionId,
        status: 'rejected',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.reviewVerification(userId, {
        submissionId,
        status: 'rejected',
        reason: '  ab  ',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(providers.setVerificationResult).not.toHaveBeenCalled();
  });

  it('propagates 409 Conflict from ProvidersService when document is missing, stale, or not pending', async () => {
    providers.setVerificationResult.mockRejectedValue(
      new ConflictException({ code: 'VERIFICATION_DOCUMENT_STALE' }),
    );
    await expect(
      service.reviewVerification(userId, { submissionId, status: 'verified' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns 404 for a missing provider', async () => {
    providers.setVerificationResult.mockRejectedValue(
      new NotFoundException('Provider not found'),
    );
    await expect(
      service.reviewVerification(userId, { submissionId, status: 'verified' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('delegates approval with submissionId to ProvidersService', async () => {
    const result = await service.reviewVerification(
      userId,
      { submissionId, status: 'verified' },
      adminId,
    );
    expect(result).toEqual(updated);
    expect(providers.setVerificationResult).toHaveBeenCalledWith(
      userId,
      'verified',
      undefined,
      submissionId,
    );
  });

  it('trims rejection reason and forwards submissionId to ProvidersService', async () => {
    providers.setVerificationResult.mockResolvedValue({
      ...updated,
      verificationStatus: 'rejected',
      verificationRejectionReason: 'Incorrect image',
    });
    await service.reviewVerification(
      userId,
      {
        submissionId,
        status: 'rejected',
        reason: '  Incorrect image  ',
      },
      adminId,
    );
    expect(providers.setVerificationResult).toHaveBeenCalledWith(
      userId,
      'rejected',
      'Incorrect image',
      submissionId,
    );
  });

  it('propagates provider database errors', async () => {
    providers.setVerificationResult.mockRejectedValue(
      new Error('database failed'),
    );
    await expect(
      service.reviewVerification(userId, { submissionId, status: 'verified' }),
    ).rejects.toThrow('database failed');
  });
});
