import { getQueueToken } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NOTIFICATIONS_QUEUE } from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { uploadConfig } from '../config/upload.config.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { UsersService } from '../users/users.service.js';
import { AdminService } from './admin.service.js';

describe('AdminService H2 (mocked ProvidersService and notifications queue)', () => {
  const providers = {
    listVerifications: vi.fn(),
    getVerificationDocumentKey: vi.fn(),
    findByUserId: vi.fn(),
    setVerificationResult: vi.fn(),
  };
  const queue = { add: vi.fn() };
  const userId = '22222222-2222-4222-8222-222222222202';
  const updated = {
    userId,
    fullName: 'Provider',
    email: 'provider@example.test',
    phone: '+966500000000',
    city: 'Riyadh',
    bio: null,
    verificationStatus: 'verified' as const,
    hasIdDocument: true,
    verificationRejectionReason: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  let service: AdminService;

  beforeEach(async () => {
    vi.clearAllMocks();
    providers.findByUserId.mockResolvedValue({ idDocumentUrl: 'sample.png' });
    providers.setVerificationResult.mockResolvedValue(updated);
    queue.add.mockResolvedValue({ id: 'queued' });
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: PostsService, useValue: {} },
        { provide: ProvidersService, useValue: providers },
        { provide: OffersService, useValue: {} },
        { provide: ReviewsService, useValue: {} },
        { provide: uploadConfig.KEY, useValue: { verificationDir: 'unused' } },
        { provide: getQueueToken(NOTIFICATIONS_QUEUE), useValue: queue },
      ],
    }).compile();
    service = moduleRef.get(AdminService);
  });

  afterEach(() => vi.restoreAllMocks());

  it('passes status and pagination to the owning service and strips extra fields', async () => {
    providers.listVerifications.mockResolvedValue({
      data: [{ ...updated, idDocumentUrl: 'private.png' }],
      total: 1,
      page: 2,
      limit: 5,
    });
    const result = await service.listVerifications({
      status: 'pending',
      page: 2,
      limit: 5,
    });
    expect(providers.listVerifications).toHaveBeenCalledWith({
      status: 'pending',
      page: 2,
      limit: 5,
    });
    expect(result).toMatchObject({ total: 1, page: 2, limit: 5 });
    expect(result.data[0]).not.toHaveProperty('idDocumentUrl');
  });

  it('rejects missing or unsafe document keys before accessing a file', async () => {
    providers.getVerificationDocumentKey.mockResolvedValue(null);
    await expect(
      service.getVerificationDocument(userId),
    ).rejects.toBeInstanceOf(NotFoundException);
    providers.getVerificationDocumentKey.mockResolvedValue('../sample.png');
    await expect(
      service.getVerificationDocument(userId),
    ).rejects.toBeInstanceOf(NotFoundException);
    providers.getVerificationDocumentKey.mockResolvedValue('sample.svg');
    await expect(
      service.getVerificationDocument(userId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('requires a trimmed rejection reason of at least three characters', async () => {
    await expect(
      service.reviewVerification(userId, { status: 'rejected' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.reviewVerification(userId, {
        status: 'rejected',
        reason: '  ab  ',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(providers.setVerificationResult).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('blocks approval without an uploaded ID before updating or queuing', async () => {
    providers.findByUserId.mockResolvedValue({ idDocumentUrl: null });
    await expect(
      service.reviewVerification(userId, { status: 'verified' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(providers.setVerificationResult).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing provider and does not queue', async () => {
    providers.findByUserId.mockResolvedValue(null);
    await expect(
      service.reviewVerification(userId, { status: 'verified' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('updates first, then enqueues a job using one eventId and approved retries', async () => {
    const result = await service.reviewVerification(userId, {
      status: 'verified',
    });
    expect(result).toEqual(updated);
    expect(providers.setVerificationResult).toHaveBeenCalledWith(
      userId,
      'verified',
      undefined,
    );
    expect(
      providers.setVerificationResult.mock.invocationCallOrder[0],
    ).toBeLessThan(queue.add.mock.invocationCallOrder[0]!);
    const [name, payload, options] = queue.add.mock.calls[0]!;
    expect(name).toBe('provider.verification_updated');
    expect(payload).toMatchObject({
      type: 'provider.verification_updated',
      recipientUserId: userId,
      recipientEmail: updated.email,
      recipientName: updated.fullName,
      verificationStatus: 'verified',
    });
    expect(options).toEqual({
      jobId: `notify-${payload.eventId}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnFail: false,
    });
  });

  it('trims rejection reason and sends it in the notification', async () => {
    providers.setVerificationResult.mockResolvedValue({
      ...updated,
      verificationStatus: 'rejected',
      verificationRejectionReason: 'Incorrect image',
    });
    await service.reviewVerification(userId, {
      status: 'rejected',
      reason: '  Incorrect image  ',
    });
    expect(providers.setVerificationResult).toHaveBeenCalledWith(
      userId,
      'rejected',
      'Incorrect image',
    );
    expect(queue.add.mock.calls[0]![1]).toMatchObject({
      verificationStatus: 'rejected',
      rejectionReason: 'Incorrect image',
    });
  });

  it('logs enqueue failure but returns the committed verification response', async () => {
    const log = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    queue.add.mockRejectedValue(new Error('Redis offline'));
    expect(
      await service.reviewVerification(userId, { status: 'verified' }),
    ).toEqual(updated);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: expect.any(String),
        userId,
        verificationStatus: 'verified',
        error: 'Redis offline',
      }),
    );
  });

  it('does not swallow a database error or enqueue a notification', async () => {
    providers.setVerificationResult.mockRejectedValue(
      new Error('database failed'),
    );
    await expect(
      service.reviewVerification(userId, { status: 'verified' }),
    ).rejects.toThrow('database failed');
    expect(queue.add).not.toHaveBeenCalled();
  });
});
