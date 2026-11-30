import { BadRequestException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import { InternalPaymentsController } from './internal-payments.controller.js';
import { PaymentsService } from './payments.service.js';

describe('InternalPaymentsController', () => {
  let controller: InternalPaymentsController;
  const mockPaymentsService = {
    createHold: vi.fn(),
  };

  const makePayment = () => ({
    id: '55555555-5555-4555-8555-555555555555',
    postId: '22222222-2222-4222-8222-222222222222',
    offerId: '44444444-4444-4444-8444-444444444444',
    clientId: '11111111-1111-4111-8111-111111111111',
    providerId: '33333333-3333-4333-8333-333333333333',
    idempotencyKey: 'hold-44444444-4444-4444-8444-444444444444',
    totalAmount: '65.00',
    providerPayoutAmount: '0.00',
    clientRefundAmount: '0.00',
    platformFeeAmount: '0.00',
    status: 'held' as const,
    heldAt: new Date('2026-11-29T10:00:00.000Z'),
    settledAt: null,
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [InternalPaymentsController],
      providers: [
        { provide: PaymentsService, useValue: mockPaymentsService },
        { provide: ConfigService, useValue: { get: vi.fn() } },
      ],
    }).compile();

    controller = moduleRef.get(InternalPaymentsController);
  });

  it('rejects missing or blank Idempotency-Key with 400 BadRequestException', async () => {
    const res = { status: vi.fn() } as unknown as Response;

    await expect(
      controller.createHold(
        '   ',
        {
          postId: '22222222-2222-4222-8222-222222222222',
          offerId: '44444444-4444-4444-8444-444444444444',
          clientId: '11111111-1111-4111-8111-111111111111',
          providerId: '33333333-3333-4333-8333-333333333333',
          totalAmount: 65,
        },
        res,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(mockPaymentsService.createHold).not.toHaveBeenCalled();
  });

  it('sets 201 Created on new hold and maps numeric + ISO fields', async () => {
    const res = { status: vi.fn() } as unknown as Response;
    mockPaymentsService.createHold.mockResolvedValue({
      payment: makePayment(),
      created: true,
    });

    const result = await controller.createHold(
      ' hold-44444444-4444-4444-8444-444444444444 ',
      {
        postId: '22222222-2222-4222-8222-222222222222',
        offerId: '44444444-4444-4444-8444-444444444444',
        clientId: '11111111-1111-4111-8111-111111111111',
        providerId: '33333333-3333-4333-8333-333333333333',
        totalAmount: 65,
      },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(HttpStatus.CREATED);
    expect(mockPaymentsService.createHold).toHaveBeenCalledWith(
      expect.objectContaining({ totalAmount: 65 }),
      'hold-44444444-4444-4444-8444-444444444444',
    );
    expect(result).toEqual({
      id: '55555555-5555-4555-8555-555555555555',
      postId: '22222222-2222-4222-8222-222222222222',
      offerId: '44444444-4444-4444-8444-444444444444',
      clientId: '11111111-1111-4111-8111-111111111111',
      providerId: '33333333-3333-4333-8333-333333333333',
      totalAmount: 65,
      providerPayoutAmount: 0,
      clientRefundAmount: 0,
      platformFeeAmount: 0,
      status: 'held',
      heldAt: '2026-11-29T10:00:00.000Z',
      settledAt: null,
    });
  });

  it('sets 200 OK on idempotent replay', async () => {
    const res = { status: vi.fn() } as unknown as Response;
    mockPaymentsService.createHold.mockResolvedValue({
      payment: makePayment(),
      created: false,
    });

    await controller.createHold(
      'hold-44444444-4444-4444-8444-444444444444',
      {
        postId: '22222222-2222-4222-8222-222222222222',
        offerId: '44444444-4444-4444-8444-444444444444',
        clientId: '11111111-1111-4111-8111-111111111111',
        providerId: '33333333-3333-4333-8333-333333333333',
        totalAmount: 65,
      },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
  });
});
