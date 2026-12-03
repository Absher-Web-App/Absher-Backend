import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, In, type Repository } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import {
  type AdminStatus,
  type ModerationItemResponse,
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  PAYMENT_SETTLEMENTS_QUEUE,
  type SettlePaymentJob,
} from '@absher/contracts';
import { ChatService } from '../chat/chat.service.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import type {
  CompletePostDto,
  CompletePostResponseDto,
} from './dto/complete-post.dto.js';
import { AdminNote } from './entities/admin-note.entity.js';
import { Review } from './entities/review.entity.js';

const COMPLETABLE_STATUSES = new Set(['assigned', 'on_the_way', 'in_progress']);

@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    @InjectRepository(Review)
    private readonly reviewsRepo: Repository<Review>,
    @InjectRepository(AdminNote)
    private readonly adminNotesRepo: Repository<AdminNote>,
    private readonly dataSource: DataSource,
    private readonly postsService: PostsService,
    private readonly providersService: ProvidersService,
    private readonly offersService: OffersService,
    private readonly chatService: ChatService,
    @InjectQueue(PAYMENT_SETTLEMENTS_QUEUE)
    private readonly settlementsQueue: Queue<SettlePaymentJob>,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
  ) {}

  async completePost(
    postId: string,
    viewer: JwtPayload,
    dto: CompletePostDto,
  ): Promise<CompletePostResponseDto> {
    const { completedPost, acceptedOffer, closedConversation } =
      await this.dataSource.transaction(async (manager) => {
        const post = await this.postsService.findById(postId, manager);
        if (!post || post.clientId !== viewer.sub) {
          throw new NotFoundException('Post not found');
        }
        if (!COMPLETABLE_STATUSES.has(post.status)) {
          throw new ConflictException(
            'Post cannot be completed in its current status',
          );
        }

        const currentOffer = await this.offersService.findAcceptedOfferByPostId(
          postId,
          manager,
        );
        if (!currentOffer) {
          throw new ConflictException('No accepted offer found for this post');
        }

        const updatedPost = await this.postsService.complete(manager, postId);

        const reviewRepo = manager.getRepository(Review);
        await reviewRepo.save(
          reviewRepo.create({
            postId,
            clientId: post.clientId,
            providerId: currentOffer.providerId,
            rating: dto.rating,
          }),
        );

        const stats = await reviewRepo
          .createQueryBuilder('review')
          .select('COALESCE(AVG(review.rating), 0)', 'avgRating')
          .addSelect('COUNT(*)::int', 'completedJobsCount')
          .where('review.provider_id = :providerId', {
            providerId: currentOffer.providerId,
          })
          .getRawOne<{
            avgRating: string | number;
            completedJobsCount: string | number;
          }>();

        const avgRating = Number(
          Number(stats?.avgRating ?? dto.rating).toFixed(2),
        );
        const completedJobsCount = Number(stats?.completedJobsCount ?? 1);

        await this.providersService.updateStats(
          manager,
          currentOffer.providerId,
          avgRating,
          completedJobsCount,
        );

        const trimmedNote =
          typeof dto.privateNote === 'string' ? dto.privateNote.trim() : '';
        if (trimmedNote.length > 0) {
          const noteRepo = manager.getRepository(AdminNote);
          await noteRepo.save(
            noteRepo.create({
              postId,
              clientId: post.clientId,
              providerId: currentOffer.providerId,
              noteText: trimmedNote,
              adminStatus: 'unread',
            }),
          );
        }

        const closed = await this.chatService.closeForOffer(
          manager,
          currentOffer.id,
          'completed',
        );

        return {
          completedPost: updatedPost,
          acceptedOffer: currentOffer,
          closedConversation: closed,
        };
      });

    this.chatService.notifyConversationClosed(closedConversation);

    await this.settlementsQueue.add(
      'release',
      {
        offerId: acceptedOffer.id,
        postId,
        action: 'release',
      },
      { jobId: `settle-${acceptedOffer.id}` },
    );

    await this.enqueueJobCompletedNotification(
      completedPost.id,
      completedPost.category?.nameEn,
      acceptedOffer.providerId,
      acceptedOffer.provider?.email,
      acceptedOffer.provider?.fullName,
      Number(acceptedOffer.offeredPrice),
    );

    return {
      postId: completedPost.id,
      status: 'completed',
      rating: dto.rating,
      paymentReleaseQueued: true,
      completedAt: (completedPost.completedAt ?? new Date()).toISOString(),
    };
  }

  async listAdminNotesForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
    const qb = this.adminNotesRepo
      .createQueryBuilder('note')
      .innerJoinAndSelect('note.client', 'client')
      .innerJoinAndSelect('note.provider', 'provider');

    if (filter.adminStatus) {
      qb.where('note.admin_status = :adminStatus', {
        adminStatus: filter.adminStatus,
      });
    }

    const [notes, total] = await qb
      .orderBy('note.createdAt', 'DESC')
      .addOrderBy('note.id', 'DESC')
      .skip((filter.page - 1) * filter.limit)
      .take(filter.limit)
      .getManyAndCount();

    const postIds = Array.from(new Set(notes.map((note) => note.postId)));
    const reviews = postIds.length
      ? await this.reviewsRepo.find({ where: { postId: In(postIds) } })
      : [];
    const ratingsByPostId = new Map(
      reviews.map((review) => [review.postId, review.rating]),
    );

    return {
      items: notes.map((note) =>
        this.toModerationItem(note, ratingsByPostId.get(note.postId) ?? null),
      ),
      total,
    };
  }

  async updateAdminNoteModeration(
    id: string,
    adminStatus: 'reviewed' | 'action_taken',
    adminActionLog?: string,
  ): Promise<ModerationItemResponse> {
    const note = await this.adminNotesRepo.findOne({
      where: { id },
      relations: { client: true, provider: true },
    });
    if (!note) {
      throw new NotFoundException('Admin note moderation item not found');
    }

    note.adminStatus = adminStatus;
    if (adminActionLog !== undefined) {
      note.adminActionLog = adminActionLog;
    }

    const [saved, review] = await Promise.all([
      this.adminNotesRepo.save(note),
      this.reviewsRepo.findOne({ where: { postId: note.postId } }),
    ]);

    return this.toModerationItem(saved, review?.rating ?? null);
  }

  async countUnreadAdminNotes(): Promise<number> {
    return this.adminNotesRepo.count({ where: { adminStatus: 'unread' } });
  }

  private async enqueueJobCompletedNotification(
    postId: string,
    categoryName: string | undefined,
    providerId: string,
    providerEmail: string | undefined,
    providerName: string | undefined,
    amount: number,
  ): Promise<void> {
    if (!providerEmail || !providerName) {
      return;
    }

    const eventId = randomUUID();
    try {
      await this.notificationsQueue.add(
        'job.completed',
        {
          eventId,
          type: 'job.completed',
          recipientUserId: providerId,
          recipientEmail: providerEmail,
          recipientName: providerName,
          postId,
          categoryName,
          amount,
        },
        { jobId: `notify-${eventId}` },
      );
    } catch (error) {
      this.logger.error(
        `Failed to enqueue job.completed notification (eventId=${eventId}, postId=${postId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private toModerationItem(
    note: AdminNote,
    rating: number | null,
  ): ModerationItemResponse {
    return {
      id: note.id,
      type: 'admin_note',
      postId: note.postId,
      clientId: note.clientId,
      clientName: note.client.fullName,
      providerId: note.providerId,
      providerName: note.provider.fullName,
      providerSuspended: note.provider.isSuspended,
      postStatusAtCancel: null,
      rating,
      text: note.noteText,
      adminStatus: note.adminStatus,
      adminActionLog: note.adminActionLog,
      createdAt: note.createdAt.toISOString(),
    };
  }
}
