import { Test, type TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import type { JwtPayload } from '@absher/common';
import { OffersController } from './offers.controller.js';
import { OffersService } from './offers.service.js';

describe('OffersController', () => {
  let controller: OffersController;

  const mockOffersService = {
    cancelOpenPost: vi.fn(),
    createOffer: vi.fn(),
    listPostOffers: vi.fn(),
    listMyOffers: vi.fn(),
    declineOffer: vi.fn(),
    acceptOffer: vi.fn(),
    cancelAndReopenPost: vi.fn(),
  };

  const clientViewer: JwtPayload = {
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'client@example.test',
    role: 'client',
  };

  const providerViewer: JwtPayload = {
    sub: '33333333-3333-4333-8333-333333333333',
    email: 'provider@example.test',
    role: 'provider',
  };

  const postId = '22222222-2222-4222-8222-222222222222';
  const offerId = '44444444-4444-4444-8444-444444444444';

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [{ provide: OffersService, useValue: mockOffersService }],
    }).compile();

    controller = moduleRef.get(OffersController);
  });

  it('sets Location header on createOffer', async () => {
    const res = { setHeader: vi.fn() } as unknown as Response;
    const expected = { id: offerId, postId, offeredPrice: 65 };
    mockOffersService.createOffer.mockResolvedValue(expected);

    const result = await controller.createOffer(
      postId,
      providerViewer,
      { offeredPrice: 65, note: 'Quick service' },
      res,
    );

    expect(res.setHeader).toHaveBeenCalledWith(
      'Location',
      `/v1/posts/${postId}/offers`,
    );
    expect(mockOffersService.createOffer).toHaveBeenCalledWith(
      postId,
      providerViewer,
      { offeredPrice: 65, note: 'Quick service' },
    );
    expect(result).toEqual(expected);
  });

  it('delegates cancelOpenPost, listPostOffers, listMyOffers, declineOffer, acceptOffer, and cancelAndReopenPost', async () => {
    mockOffersService.cancelOpenPost.mockResolvedValue({ id: postId });
    mockOffersService.listPostOffers.mockResolvedValue({ data: [], total: 0 });
    mockOffersService.listMyOffers.mockResolvedValue({ data: [], total: 0 });
    mockOffersService.declineOffer.mockResolvedValue({
      id: offerId,
      status: 'rejected',
    });
    mockOffersService.acceptOffer.mockResolvedValue({
      acceptedOfferId: offerId,
    });
    mockOffersService.cancelAndReopenPost.mockResolvedValue({
      settlementQueued: 'refund_full',
    });

    await controller.cancelOpenPost(postId, clientViewer);
    await controller.listPostOffers(postId, clientViewer, {
      sort: 'offeredPriceAsc',
      page: 1,
      limit: 20,
    });
    await controller.listMyOffers(providerViewer, { page: 1, limit: 20 });
    await controller.declineOffer(postId, offerId, clientViewer);
    await controller.acceptOffer(postId, offerId, clientViewer, 'corr-abc');
    await controller.cancelAndReopenPost(postId, clientViewer, {
      reason: 'Changed plans before departure',
    });

    expect(mockOffersService.cancelOpenPost).toHaveBeenCalledWith(
      postId,
      clientViewer,
    );
    expect(mockOffersService.listPostOffers).toHaveBeenCalledWith(
      postId,
      clientViewer,
      { sort: 'offeredPriceAsc', page: 1, limit: 20 },
    );
    expect(mockOffersService.listMyOffers).toHaveBeenCalledWith(
      providerViewer,
      { page: 1, limit: 20 },
    );
    expect(mockOffersService.declineOffer).toHaveBeenCalledWith(
      postId,
      offerId,
      clientViewer,
    );
    expect(mockOffersService.acceptOffer).toHaveBeenCalledWith(
      postId,
      offerId,
      clientViewer,
      'corr-abc',
    );
    expect(mockOffersService.cancelAndReopenPost).toHaveBeenCalledWith(
      postId,
      clientViewer,
      { reason: 'Changed plans before departure' },
    );
  });
});
