import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { EntityManager } from 'typeorm';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';
import { OffersService } from './offers.service.js';

const cancellation = () => ({
  id: 'cancel',
  postId: 'post',
  clientId: 'client',
  providerId: 'provider',
  client: { fullName: 'Client' },
  provider: { fullName: 'Provider', isSuspended: true },
  postStatusAtCancel: 'assigned',
  reason: 'A reason',
  adminStatus: 'unread',
  adminActionLog: null,
  createdAt: new Date(0),
});

describe('OffersService frozen read helpers', () => {
  let module: TestingModule;
  let service: OffersService;
  let offers: { findOneBy: ReturnType<typeof vi.fn> };
  let cancellations: {
    findAndCount: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
    countBy: ReturnType<typeof vi.fn>;
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    offers = { findOneBy: vi.fn().mockResolvedValue(null) };
    cancellations = {
      findAndCount: vi.fn().mockResolvedValue([[cancellation()], 1]),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
      findOne: vi.fn().mockResolvedValue(cancellation()),
      countBy: vi.fn().mockResolvedValue(2),
    };
    module = await Test.createTestingModule({
      providers: [
        OffersService,
        { provide: getRepositoryToken(Offer), useValue: offers },
        {
          provide: getRepositoryToken(PostCancellation),
          useValue: cancellations,
        },
      ],
    }).compile();
    service = module.get(OffersService);
  });
  afterEach(async () => module.close());
  it('limits accepted lookup to the post and uses the transaction repository', async () => {
    const transactionRepo = {
      findOneBy: vi.fn().mockResolvedValue({ id: 'accepted' }),
    };
    const manager = { getRepository: vi.fn(() => transactionRepo) };
    await expect(
      service.findAcceptedOfferByPostId(
        'post',
        manager as unknown as EntityManager,
      ),
    ).resolves.toEqual({ id: 'accepted' });
    expect(transactionRepo.findOneBy).toHaveBeenCalledWith({
      postId: 'post',
      status: 'accepted',
    });
    expect(offers.findOneBy).not.toHaveBeenCalled();
  });
  it('maps bounded moderation results without leaking entities', async () => {
    const result = await service.listCancellationsForAdmin({
      adminStatus: 'unread',
      page: 2,
      limit: 5,
    });
    expect(cancellations.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { adminStatus: 'unread' },
        skip: 5,
        take: 5,
      }),
    );
    expect(result).toMatchObject({
      total: 1,
      items: [
        {
          type: 'cancellation',
          providerSuspended: true,
          text: 'A reason',
          rating: null,
        },
      ],
    });
    expect(result.items[0]).not.toHaveProperty('client');
  });
  it('updates moderation and preserves an omitted action log', async () => {
    await service.updateCancellationModeration('cancel', 'reviewed');
    expect(cancellations.update).toHaveBeenCalledWith('cancel', {
      adminStatus: 'reviewed',
    });
  });
  it('returns 404 for missing moderation items', async () => {
    cancellations.update.mockResolvedValue({ affected: 0 });
    await expect(
      service.updateCancellationModeration('missing', 'reviewed'),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('counts only unread cancellations', async () => {
    await expect(service.countUnreadCancellations()).resolves.toBe(2);
    expect(cancellations.countBy).toHaveBeenCalledWith({
      adminStatus: 'unread',
    });
  });
});
