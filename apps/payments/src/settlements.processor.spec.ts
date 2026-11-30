import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { type Job, UnrecoverableError } from 'bullmq';
import { DataSource } from 'typeorm';
import type { SettlePaymentJob } from '@absher/contracts';
import { paymentsConfig } from './config/payments.config.js';
import { Payment } from './entities/payment.entity.js';
import { PaymentsService } from './payments.service.js';
import { calculateSettlementAmounts } from './settlement-math.js';
import { SettlementsProcessor } from './settlements.processor.js';

describe('calculateSettlementAmounts', () => {
  it('conserves odd amounts on split_50_50 (15.01 -> 7.50 provider + 7.51 client)', () => {
    const result = calculateSettlementAmounts('15.01', 'split_50_50', 10);

    expect(result).toEqual({
      status: 'split_50_50',
      providerPayoutAmount: '7.50',
      clientRefundAmount: '7.51',
      platformFeeAmount: '0.00',
    });
    const sum =
      Number(result.providerPayoutAmount) +
      Number(result.clientRefundAmount) +
      Number(result.platformFeeAmount);
    expect(sum).toBeCloseTo(15.01, 2);
  });

  it('computes release with PLATFORM_FEE_PERCENT and exact integer rounding', () => {
    expect(calculateSettlementAmounts('65.50', 'release', 10)).toEqual({
      status: 'released',
      providerPayoutAmount: '58.95',
      clientRefundAmount: '0.00',
      platformFeeAmount: '6.55',
    });

    const oddRelease = calculateSettlementAmounts('15.05', 'release', 10);
    expect(oddRelease).toEqual({
      status: 'released',
      providerPayoutAmount: '13.54',
      clientRefundAmount: '0.00',
      platformFeeAmount: '1.51',
    });
  });

  it('computes refund_full with 100% client refund and zero fee', () => {
    expect(calculateSettlementAmounts('80.00', 'refund_full', 10)).toEqual({
      status: 'refunded_full',
      providerPayoutAmount: '0.00',
      clientRefundAmount: '80.00',
      platformFeeAmount: '0.00',
    });
  });

  it('throws a descriptive Error on unknown settlement action', () => {
    expect(() =>
      calculateSettlementAmounts('80.00', 'invalid' as never, 10),
    ).toThrow('Unknown settlement action: invalid');
  });
});

describe('PaymentsService.settlePayment & SettlementsProcessor', () => {
  let service: PaymentsService;
  let processor: SettlementsProcessor;

  const mockRepo = {
    findOne: vi.fn(),
    findOneBy: vi.fn(),
    findAndCount: vi.fn(),
    create: vi.fn(),
    save: vi.fn(async (entity: Payment) => entity),
  };

  const mockDataSource = {
    transaction: vi.fn(
      async (
        cb: (manager: { getRepository: () => typeof mockRepo }) => unknown,
      ) => cb({ getRepository: () => mockRepo }),
    ),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        SettlementsProcessor,
        { provide: getRepositoryToken(Payment), useValue: mockRepo },
        { provide: DataSource, useValue: mockDataSource },
        {
          provide: paymentsConfig.KEY,
          useValue: {
            port: 3002,
            internalApiKey: 'test-key-minimum-16-chars',
            platformFeePercent: 10,
          },
        },
      ],
    }).compile();

    service = moduleRef.get(PaymentsService);
    processor = moduleRef.get(SettlementsProcessor);
  });

  it('throws UnrecoverableError when payment row is missing', async () => {
    mockRepo.findOne.mockResolvedValue(null);

    await expect(
      service.settlePayment({
        offerId: '44444444-4444-4444-8444-444444444444',
        postId: '22222222-2222-4222-8222-222222222222',
        action: 'release',
      }),
    ).rejects.toThrow(UnrecoverableError);
    expect(mockRepo.save).not.toHaveBeenCalled();
  });

  it('throws UnrecoverableError when postId mismatches', async () => {
    mockRepo.findOne.mockResolvedValue({
      id: '55555555-5555-4555-8555-555555555555',
      postId: '22222222-2222-4222-8222-222222222222',
      offerId: '44444444-4444-4444-8444-444444444444',
      status: 'held',
      totalAmount: '65.00',
    });

    await expect(
      service.settlePayment({
        offerId: '44444444-4444-4444-8444-444444444444',
        postId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        action: 'release',
      }),
    ).rejects.toThrow(UnrecoverableError);
    expect(mockRepo.save).not.toHaveBeenCalled();
  });

  it('skips idempotently when payment is already settled', async () => {
    const alreadySettled = {
      id: '55555555-5555-4555-8555-555555555555',
      postId: '22222222-2222-4222-8222-222222222222',
      offerId: '44444444-4444-4444-8444-444444444444',
      status: 'released',
      totalAmount: '65.00',
    };
    mockRepo.findOne.mockResolvedValue(alreadySettled);

    const res = await service.settlePayment({
      offerId: alreadySettled.offerId,
      postId: alreadySettled.postId,
      action: 'release',
    });

    expect(res).toBe(alreadySettled);
    expect(mockRepo.save).not.toHaveBeenCalled();
  });

  it('SettlementsProcessor re-throws errors so BullMQ retries or routes to DLQ', async () => {
    mockRepo.findOne.mockRejectedValue(new Error('transient DB glitch'));

    const job = {
      id: 'settle-44444444-4444-4444-8444-444444444444',
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        offerId: '44444444-4444-4444-8444-444444444444',
        postId: '22222222-2222-4222-8222-222222222222',
        action: 'release',
      },
    } as Job<SettlePaymentJob>;

    await expect(processor.process(job)).rejects.toThrow('transient DB glitch');
    expect(() =>
      processor.onFailed(job, new UnrecoverableError('poison')),
    ).not.toThrow();
  });
});
