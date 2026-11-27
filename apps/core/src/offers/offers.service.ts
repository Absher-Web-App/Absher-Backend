import { Injectable, NotImplementedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { AdminStatus, ModerationItemResponse } from '@absher/contracts';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';

@Injectable()
export class OffersService {
  constructor(
    @InjectRepository(Offer)
    private readonly offersRepo: Repository<Offer>,
    @InjectRepository(PostCancellation)
    private readonly cancellationsRepo: Repository<PostCancellation>,
  ) {}

  async listCancellationsForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
    void this.offersRepo;
    void this.cancellationsRepo;
    void filter;
    throw new NotImplementedException(
      'TODO(BE-3): OffersService.listCancellationsForAdmin',
    );
  }

  async updateCancellationModeration(
    id: string,
    adminStatus: 'reviewed' | 'action_taken',
    adminActionLog?: string,
  ): Promise<ModerationItemResponse> {
    void id;
    void adminStatus;
    void adminActionLog;
    throw new NotImplementedException(
      'TODO(BE-3): OffersService.updateCancellationModeration',
    );
  }

  async countUnreadCancellations(): Promise<number> {
    throw new NotImplementedException(
      'TODO(BE-3): OffersService.countUnreadCancellations',
    );
  }
}
