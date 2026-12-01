import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import type { AdminStatus, ModerationItemResponse } from '@absher/contracts';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';

@Injectable()
export class OffersService {
  constructor(
    @InjectRepository(Offer) private readonly offersRepo: Repository<Offer>,
    @InjectRepository(PostCancellation)
    private readonly cancellationsRepo: Repository<PostCancellation>,
  ) {}

  async findAcceptedOfferByPostId(
    postId: string,
    manager?: EntityManager,
  ): Promise<Offer | null> {
    return (manager?.getRepository(Offer) ?? this.offersRepo).findOneBy({
      postId,
      status: 'accepted',
    });
  }

  async listCancellationsForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
    const [rows, total] = await this.cancellationsRepo.findAndCount({
      where: filter.adminStatus ? { adminStatus: filter.adminStatus } : {},
      relations: { client: true, provider: true },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (filter.page - 1) * filter.limit,
      take: filter.limit,
    });
    return { items: rows.map((row) => this.toModerationItem(row)), total };
  }

  async updateCancellationModeration(
    id: string,
    adminStatus: 'reviewed' | 'action_taken',
    adminActionLog?: string,
  ): Promise<ModerationItemResponse> {
    const result = await this.cancellationsRepo.update(id, {
      adminStatus,
      ...(adminActionLog !== undefined ? { adminActionLog } : {}),
    });
    if (!result.affected) throw new NotFoundException('Cancellation not found');
    const row = await this.cancellationsRepo.findOne({
      where: { id },
      relations: { client: true, provider: true },
    });
    if (!row) throw new NotFoundException('Cancellation not found');
    return this.toModerationItem(row);
  }

  async countUnreadCancellations(): Promise<number> {
    return this.cancellationsRepo.countBy({ adminStatus: 'unread' });
  }

  private toModerationItem(row: PostCancellation): ModerationItemResponse {
    return {
      id: row.id,
      type: 'cancellation',
      postId: row.postId,
      clientId: row.clientId,
      clientName: row.client.fullName,
      providerId: row.providerId,
      providerName: row.provider.fullName,
      providerSuspended: row.provider.isSuspended,
      postStatusAtCancel: row.postStatusAtCancel,
      rating: null,
      text: row.reason,
      adminStatus: row.adminStatus,
      adminActionLog: row.adminActionLog,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
