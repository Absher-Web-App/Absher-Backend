import { Test, type TestingModule } from '@nestjs/testing';
import type { JwtPayload } from '@absher/common';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

describe('ReviewsController', () => {
  let controller: ReviewsController;

  const mockReviewsService = {
    completePost: vi.fn(),
  };

  const clientViewer: JwtPayload = {
    sub: '11111111-1111-4111-8111-111111111111',
    email: 'client@example.test',
    role: 'client',
  };

  const postId = '22222222-2222-4222-8222-222222222222';

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [ReviewsController],
      providers: [{ provide: ReviewsService, useValue: mockReviewsService }],
    }).compile();

    controller = moduleRef.get(ReviewsController);
  });

  it('delegates completePost to ReviewsService', async () => {
    const expected = {
      postId,
      status: 'completed' as const,
      rating: 5,
      paymentReleaseQueued: true,
      completedAt: '2026-11-29T12:00:00.000Z',
    };
    mockReviewsService.completePost.mockResolvedValue(expected);

    const result = await controller.completePost(postId, clientViewer, {
      rating: 5,
      privateNote: 'Great service',
    });

    expect(mockReviewsService.completePost).toHaveBeenCalledWith(
      postId,
      clientViewer,
      { rating: 5, privateNote: 'Great service' },
    );
    expect(result).toEqual(expected);
  });
});
