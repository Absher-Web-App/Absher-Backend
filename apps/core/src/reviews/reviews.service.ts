import { Injectable, NotImplementedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { AdminStatus, ModerationItemResponse } from '@absher/contracts';
import { AdminNote } from './entities/admin-note.entity.js';
import { Review } from './entities/review.entity.js';

@Injectable()
export class ReviewsService {
  constructor(
    @InjectRepository(Review)
    private readonly reviewsRepo: Repository<Review>,
    @InjectRepository(AdminNote)
    private readonly adminNotesRepo: Repository<AdminNote>,
  ) {}

  async listAdminNotesForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
    void this.reviewsRepo;
    void this.adminNotesRepo;
    void filter;
    throw new NotImplementedException(
      'TODO(BE-3): ReviewsService.listAdminNotesForAdmin',
    );
  }

  async updateAdminNoteModeration(
    id: string,
    adminStatus: 'reviewed' | 'action_taken',
    adminActionLog?: string,
  ): Promise<ModerationItemResponse> {
    void id;
    void adminStatus;
    void adminActionLog;
    throw new NotImplementedException(
      'TODO(BE-3): ReviewsService.updateAdminNoteModeration',
    );
  }

  async countUnreadAdminNotes(): Promise<number> {
    throw new NotImplementedException(
      'TODO(BE-3): ReviewsService.countUnreadAdminNotes',
    );
  }
}
