import { Logger } from '@nestjs/common';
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

  it('conserves 1 minor unit on split_50_50 (0.01 -> 0.00 provider + 0.01 client)', () => {
    expect(calculateSettlementAmounts('0.01', 'split_50_50', 10)).toEqual({
      status: 'split_50_50',
      providerPayoutAmount: '0.00',
      clientRefundAmount: '0.01',
      platformFeeAmount: '0.00',
    });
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

    expect(calculateSettlementAmounts('50.00', 'release', 0)).toEqual({
      status: 'released',
      providerPayoutAmount: '50.00',
      clientRefundAmount: '0.00',
      platformFeeAmount: '0.00',
    });

    expect(calculateSettlementAmounts('50.00', 'release', 100)).toEqual({
      status: 'released',
      providerPayoutAmount: '0.00',
      clientRefundAmount: '0.00',
      platformFeeAmount: '50.00',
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

  it('rejects invalid totalAmount or unknown settlement action', () => {
    expect(() => calculateSettlementAmounts('0', 'release', 10)).toThrow(
      'Invalid payment totalAmount: 0',
    );
    expect(() => calculateSettlementAmounts('-5.00', 'release', 10)).toThrow(
      'Invalid payment totalAmount: -5.00',
    );
    expect(() => calculateSettlementAmounts('abc', 'release', 10)).toThrow(
      'Invalid payment totalAmount: abc',
    );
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

  it('treats a missing postId as an unrecoverable mismatch', async () => {
    mockRepo.findOne.mockResolvedValue({
      postId: '22222222-2222-4222-8222-222222222222',
      status: 'held',
    });

    await expect(
      service.settlePayment({
        offerId: '44444444-4444-4444-8444-444444444444',
        action: 'release',
      } as SettlePaymentJob),
    ).rejects.toThrow(UnrecoverableError);
  });

  it('settles when the job uses uppercase UUIDs', async () => {
    const postId = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
    mockRepo.findOne.mockResolvedValue({
      postId,
      status: 'held',
      totalAmount: '65.00',
    });

    const settled = await service.settlePayment({
      offerId: 'FEDCBAFE-DCBA-4FED-8CBA-FEDCBAFEDCBA',
      postId: postId.toUpperCase(),
      action: 'release',
    });

    expect(settled.status).toBe('released');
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

  it('SettlementsProcessor re-throws transient and UnrecoverableError and logs DLQ failures', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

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

    mockRepo.findOne.mockRejectedValueOnce(new Error('transient DB glitch'));
    await expect(processor.process(job)).rejects.toThrow('transient DB glitch');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed on attempt 1: transient DB glitch'),
    );

    mockRepo.findOne.mockResolvedValueOnce(null);
    await expect(processor.process(job)).rejects.toThrow(UnrecoverableError);

    errorSpy.mockClear();
    processor.onFailed(job, new Error('transient retry remaining'));
    expect(errorSpy).not.toHaveBeenCalled();

    errorSpy.mockClear();
    processor.onFailed(job, new UnrecoverableError('poison'));
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('DLQ: settlement job'),
    );

    errorSpy.mockClear();
    processor.onFailed(
      { ...job, attemptsMade: 3 } as Job<SettlePaymentJob>,
      new Error('exhausted'),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('DLQ: settlement job'),
    );

    errorSpy.mockRestore();
  });
});
