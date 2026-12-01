import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { AdminStatus, ModerationItemResponse } from '@absher/contracts';
import { AdminNote } from './entities/admin-note.entity.js';
import { Review } from './entities/review.entity.js';

@Injectable()
export class ReviewsService {
  constructor(
    @InjectRepository(Review) private readonly reviewsRepo: Repository<Review>,
    @InjectRepository(AdminNote)
    private readonly adminNotesRepo: Repository<AdminNote>,
  ) {}

  async listAdminNotesForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
    const [rows, total] = await this.adminNotesRepo.findAndCount({
      where: filter.adminStatus ? { adminStatus: filter.adminStatus } : {},
      relations: { client: true, provider: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (filter.page - 1) * filter.limit,
      take: filter.limit,
    });
    return { items: await this.toModerationItems(rows), total };
  }

  async updateAdminNoteModeration(
    id: string,
    adminStatus: 'reviewed' | 'action_taken',
    adminActionLog?: string,
  ): Promise<ModerationItemResponse> {
    const result = await this.adminNotesRepo.update(id, {
      adminStatus,
      ...(adminActionLog !== undefined ? { adminActionLog } : {}),
    });
    if (!result.affected) throw new NotFoundException('Admin note not found');
    const row = await this.adminNotesRepo.findOne({
      where: { id },
      relations: { client: true, provider: true },
    });
    if (!row) throw new NotFoundException('Admin note not found');
    return (await this.toModerationItems([row]))[0];
  }

  async countUnreadAdminNotes(): Promise<number> {
    return this.adminNotesRepo.countBy({ adminStatus: 'unread' });
  }

  private async toModerationItems(
    rows: AdminNote[],
  ): Promise<ModerationItemResponse[]> {
    if (!rows.length) return [];
    const reviews = await this.reviewsRepo
      .createQueryBuilder('review')
      .where('review.post_id IN (:...ids)', {
        ids: rows.map((row) => row.postId),
      })
      .getMany();
    const ratings = new Map(
      reviews.map((review) => [review.postId, review.rating]),
    );
    return rows.map((row) => ({
      id: row.id,
      type: 'admin_note',
      postId: row.postId,
      clientId: row.clientId,
      clientName: row.client.fullName,
      providerId: row.providerId,
      providerName: row.provider.fullName,
      providerSuspended: row.provider.isSuspended,
      postStatusAtCancel: null,
      rating: ratings.get(row.postId) ?? null,
      text: row.noteText,
      adminStatus: row.adminStatus,
      adminActionLog: row.adminActionLog,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
