import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, type EntityManager, type Repository } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import {
  type AdminStatus,
  type CreatePaymentHoldRequest,
  type ModerationItemResponse,
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  PAYMENT_SETTLEMENTS_QUEUE,
  type PaymentResponse,
  type PostStatusAtCancel,
  type SettlePaymentJob,
} from '@absher/contracts';
import { ChatService } from '../chat/chat.service.js';
import { type PostResponseDto, PostsService } from '../posts/posts.service.js';
import type { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { ProvidersService } from '../providers/providers.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import type { CreateOfferDto } from './dto/create-offer.dto.js';
import type {
  ListMyOffersQueryDto,
  ListPostOffersQueryDto,
  OfferSort,
} from './dto/offer-query.dto.js';
import type {
  MyOfferResponseDto,
  OfferResponseDto,
  PaginatedMyOffersResponseDto,
  PaginatedOffersResponseDto,
} from './dto/offer-response.dto.js';
import type {
  AcceptOfferResponseDto,
  CancelReopenDto,
  CancelReopenResponseDto,
} from './dto/settlement-offer.dto.js';
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';
import { offersPaymentsConfig } from './offers-payments.config.js';

const HOLD_REQUEST_TIMEOUT_MS = 2000;
const HOLD_MAX_ATTEMPTS = 2;

@Injectable()
export class OffersService {
  private readonly logger = new Logger(OffersService.name);

  constructor(
    @InjectRepository(Offer)
    private readonly offersRepo: Repository<Offer>,
    @InjectRepository(PostCancellation)
    private readonly cancellationsRepo: Repository<PostCancellation>,
    private readonly dataSource: DataSource,
    private readonly postsService: PostsService,
    private readonly usersService: UsersService,
    private readonly providersService: ProvidersService,
    private readonly chatService: ChatService,
    @InjectQueue(PAYMENT_SETTLEMENTS_QUEUE)
    private readonly settlementsQueue: Queue<SettlePaymentJob>,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
    @Inject(offersPaymentsConfig.KEY)
    private readonly paymentsCfg: ConfigType<typeof offersPaymentsConfig>,
  ) {}

  async cancelOpenPost(
    postId: string,
    viewer: JwtPayload,
  ): Promise<PostResponseDto> {
    return this.dataSource.transaction(async (manager) => {
      const post = await this.postsService.findById(postId, manager);
      if (!post || post.clientId !== viewer.sub) {
        throw new NotFoundException('Post not found');
      }
      if (post.status !== 'open') {
        throw new ConflictException('Only open posts can be cancelled');
      }

      const cancelledPost = await this.postsService.cancelIfOpen(
        manager,
        postId,
      );
      await manager
        .getRepository(Offer)
        .update({ postId, status: 'pending' }, { status: 'rejected' });

      return this.postsService.toPostResponseDto(cancelledPost, viewer, 0);
    });
  }

  async createOffer(
    postId: string,
    viewer: JwtPayload,
    dto: CreateOfferDto,
  ): Promise<OfferResponseDto> {
    const [providerUser, isVerified] = await Promise.all([
      this.usersService.findById(viewer.sub),
      this.providersService.isVerified(viewer.sub),
    ]);

    if (!providerUser || providerUser.isSuspended || !isVerified) {
      throw new ForbiddenException(
        'Only verified, active providers can submit offers',
      );
    }

    const post = await this.postsService.findById(postId);
    if (!post) {
      throw new NotFoundException('Post not found');
    }
    if (post.clientId === viewer.sub) {
      throw new ForbiddenException('Cannot submit an offer on your own post');
    }
    if (post.status !== 'open') {
      throw new ConflictException('Post is not open for offers');
    }
    if (
      post.timingType === 'asap' &&
      post.expiresAt !== null &&
      post.expiresAt.getTime() <= Date.now()
    ) {
      throw new ConflictException('Post has expired');
    }

    const offeredMinor = Math.round(dto.offeredPrice * 100);
    const maxMinor = Math.round(Number(post.maxPrice) * 100);
    if (offeredMinor <= 0 || offeredMinor > maxMinor) {
      throw new BadRequestException(
        'offeredPrice must be greater than 0 and not exceed post maxPrice',
      );
    }

    const previousCancellation = await this.cancellationsRepo.findOne({
      where: { postId, providerId: viewer.sub },
    });
    if (previousCancellation) {
      throw new ConflictException(
        'Cannot submit another offer on a post after cancellation',
      );
    }

    const normalizedNote =
      typeof dto.note === 'string' ? dto.note.trim() || null : null;

    const offer = this.offersRepo.create({
      postId,
      providerId: viewer.sub,
      offeredPrice: (offeredMinor / 100).toFixed(2),
      note: normalizedNote,
      status: 'pending',
    });

    const saved = await this.offersRepo.save(offer);
    const providerProfile = await this.providersService.findByUserId(
      viewer.sub,
    );

    await this.enqueueOfferCreatedNotification(post, saved);

    return this.toOfferResponseDto(saved, providerUser, providerProfile);
  }

  async listPostOffers(
    postId: string,
    viewer: JwtPayload,
    query: ListPostOffersQueryDto,
  ): Promise<PaginatedOffersResponseDto> {
    const post = await this.postsService.findById(postId);
    if (!post || post.clientId !== viewer.sub) {
      throw new NotFoundException('Post not found');
    }

    const qb = this.offersRepo
      .createQueryBuilder('offer')
      .innerJoinAndSelect('offer.provider', 'providerUser')
      .leftJoin('provider_profiles', 'pp', 'pp.user_id = offer.provider_id')
      .where('offer.post_id = :postId', { postId });

    this.applyPostOffersSort(qb, query.sort);

    const [offers, total] = await qb
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();

    const profiles = offers.length
      ? await this.providersService.findByUserIds(
          Array.from(new Set(offers.map((offer) => offer.providerId))),
        )
      : new Map<string, ProviderProfile>();

    return {
      data: offers.map((offer) =>
        this.toOfferResponseDto(
          offer,
          offer.provider,
          profiles.get(offer.providerId) ?? null,
        ),
      ),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async listMyOffers(
    viewer: JwtPayload,
    query: ListMyOffersQueryDto,
  ): Promise<PaginatedMyOffersResponseDto> {
    const qb = this.offersRepo
      .createQueryBuilder('offer')
      .innerJoinAndSelect('offer.provider', 'providerUser')
      .innerJoinAndSelect('offer.post', 'post')
      .innerJoinAndSelect('post.category', 'category')
      .leftJoinAndSelect('post.client', 'postClient')
      .leftJoinAndSelect('post.assignedProvider', 'assignedProvider')
      .where('offer.provider_id = :providerId', { providerId: viewer.sub });

    if (query.status) {
      qb.andWhere('offer.status = :status', { status: query.status });
    }

    const [offers, total] = await qb
      .orderBy('offer.createdAt', 'DESC')
      .addOrderBy('offer.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();

    if (offers.length === 0) {
      return {
        data: [],
        total,
        page: query.page,
        limit: query.limit,
      };
    }

    const postIds = Array.from(new Set(offers.map((offer) => offer.postId)));
    const [providerProfile, offerCounts] = await Promise.all([
      this.providersService.findByUserId(viewer.sub),
      this.getActiveOfferCounts(postIds),
    ]);

    const data: MyOfferResponseDto[] = offers.map((offer) => ({
      ...this.toOfferResponseDto(offer, offer.provider, providerProfile),
      post: this.postsService.toPostResponseDto(
        offer.post,
        viewer,
        offerCounts.get(offer.postId) ?? 0,
      ),
    }));

    return {
      data,
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async declineOffer(
    postId: string,
    offerId: string,
    viewer: JwtPayload,
  ): Promise<OfferResponseDto> {
    const declined = await this.dataSource.transaction(async (manager) => {
      const post = await this.postsService.findById(postId, manager);
      if (!post || post.clientId !== viewer.sub) {
        throw new NotFoundException('Post not found');
      }
      if (post.status !== 'open') {
        throw new ConflictException(
          'Offers can only be declined while the post is open',
        );
      }

      const offerRepo = manager.getRepository(Offer);
      const offer = await offerRepo.findOne({
        where: { id: offerId, postId },
        relations: { provider: true },
      });
      if (!offer) {
        throw new NotFoundException('Offer not found');
      }
      if (offer.status !== 'pending') {
        throw new ConflictException('Only pending offers can be declined');
      }

      const updated = await offerRepo.update(
        { id: offerId, postId, status: 'pending' },
        { status: 'rejected' },
      );
      if (!updated.affected) {
        throw new ConflictException('Only pending offers can be declined');
      }

      offer.status = 'rejected';
      return offer;
    });

    const profile = await this.providersService.findByUserId(
      declined.providerId,
    );

    return this.toOfferResponseDto(declined, declined.provider, profile);
  }

  async acceptOffer(
    postId: string,
    offerId: string,
    viewer: JwtPayload,
    correlationId: string = randomUUID(),
  ): Promise<AcceptOfferResponseDto> {
    const post = await this.postsService.findById(postId);
    if (!post || post.clientId !== viewer.sub) {
      throw new NotFoundException('Post not found');
    }
    if (post.status !== 'open') {
      throw new ConflictException('Post is not open for offer acceptance');
    }
    if (
      post.timingType === 'asap' &&
      post.expiresAt !== null &&
      post.expiresAt.getTime() <= Date.now()
    ) {
      throw new ConflictException('Post has expired');
    }

    const offer = await this.offersRepo.findOne({
      where: { id: offerId, postId },
      relations: { provider: true },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    if (offer.status !== 'pending') {
      throw new ConflictException('Only pending offers can be accepted');
    }

    const [providerUser, isVerified] = await Promise.all([
      offer.provider ?? this.usersService.findById(offer.providerId),
      this.providersService.isVerified(offer.providerId),
    ]);
    if (!providerUser || providerUser.isSuspended || !isVerified) {
      throw new ConflictException(
        'Provider is suspended or no longer verified',
      );
    }

    const skipPaymentHold =
      this.paymentsCfg.skipPaymentHold === true &&
      !this.paymentsCfg.isProduction;

    const hold = skipPaymentHold
      ? this.createDemoPaymentHold(
          post.id,
          offer.id,
          post.clientId,
          offer.providerId,
          Number(offer.offeredPrice),
        )
      : await this.requestPaymentHold(
          {
            postId: post.id,
            offerId: offer.id,
            clientId: post.clientId,
            providerId: offer.providerId,
            totalAmount: Number(offer.offeredPrice),
          },
          correlationId,
        );

    let acceptTxResult: {
      assignedPost: Awaited<ReturnType<PostsService['markAssigned']>>;
      conversation: Awaited<ReturnType<ChatService['openForOffer']>>;
    };
    try {
      acceptTxResult = await this.dataSource.transaction(async (manager) => {
        const freshPost = await this.postsService.findById(postId, manager);
        if (!freshPost || freshPost.clientId !== viewer.sub) {
          throw new NotFoundException('Post not found');
        }
        if (freshPost.status !== 'open') {
          throw new ConflictException('Post is no longer open');
        }
        if (
          freshPost.timingType === 'asap' &&
          freshPost.expiresAt !== null &&
          freshPost.expiresAt.getTime() <= Date.now()
        ) {
          throw new ConflictException('Post has expired');
        }

        // Acquire the job_posts row lock first so concurrent accepts on different
        // offers serialize on the post row instead of deadlocking across offer rows.
        const assigned = await this.postsService.markAssigned(
          manager,
          postId,
          offer.providerId,
        );

        const offerRepo = manager.getRepository(Offer);
        const acceptedResult = await offerRepo.update(
          { id: offerId, postId, status: 'pending' },
          { status: 'accepted' },
        );
        if (!acceptedResult.affected) {
          throw new ConflictException('Offer is no longer pending');
        }

        await offerRepo
          .createQueryBuilder()
          .update(Offer)
          .set({ status: 'rejected' })
          .where('post_id = :postId', { postId })
          .andWhere('id != :offerId', { offerId })
          .andWhere('status = :status', { status: 'pending' })
          .execute();

        const conversation = await this.chatService.openForOffer(manager, {
          offerId: offer.id,
          postId: post.id,
          clientId: post.clientId,
          providerId: offer.providerId,
        });

        return { assignedPost: assigned, conversation };
      });
    } catch (error) {
      if (!skipPaymentHold) {
        await this.compensateUnacceptedHold(offer.id, post.id);
      }
      throw error;
    }

    const { assignedPost, conversation } = acceptTxResult;
    this.chatService.notifyConversationOpened(conversation);

    await this.enqueueNotificationSafe({
      type: 'offer.accepted',
      recipientUserId: offer.providerId,
      recipientEmail: providerUser.email,
      recipientName: providerUser.fullName,
      postId: post.id,
      categoryName: post.category?.nameEn,
      amount: Number(offer.offeredPrice),
    });

    return {
      post: this.postsService.toPostResponseDto(assignedPost, viewer, 1),
      acceptedOfferId: offer.id,
      paymentHoldId: hold.id,
      heldAmount: hold.totalAmount,
    };
  }

  async cancelAndReopenPost(
    postId: string,
    viewer: JwtPayload,
    dto: CancelReopenDto,
  ): Promise<CancelReopenResponseDto> {
    const trimmedReason = dto.reason.trim();
    if (trimmedReason.length < 5) {
      throw new BadRequestException(
        'reason must contain at least 5 non-whitespace characters',
      );
    }

    let newExpiresAtDate: Date | undefined;
    if (dto.newExpiresAt !== undefined && dto.newExpiresAt !== null) {
      newExpiresAtDate = new Date(dto.newExpiresAt);
      if (
        Number.isNaN(newExpiresAtDate.getTime()) ||
        newExpiresAtDate.getTime() <= Date.now()
      ) {
        throw new BadRequestException(
          'newExpiresAt must be a future timestamp',
        );
      }
    }

    const {
      reopenedPost,
      acceptedOffer,
      postStatusAtCancel,
      closedConversation,
    } = await this.dataSource.transaction(async (manager) => {
      const post = await this.postsService.findById(postId, manager);
      if (!post || post.clientId !== viewer.sub) {
        throw new NotFoundException('Post not found');
      }
      if (post.status === 'in_progress') {
        throw new ConflictException(
          'Cannot cancel post once work is in progress',
        );
      }
      if (post.status !== 'assigned' && post.status !== 'on_the_way') {
        throw new ConflictException(
          'Only assigned or on_the_way posts can be cancelled and reopened',
        );
      }

      if (newExpiresAtDate && post.timingType !== 'asap') {
        throw new BadRequestException(
          'newExpiresAt is only valid for ASAP posts',
        );
      }

      const currentOffer = await this.findAcceptedOfferByPostId(
        postId,
        manager,
      );
      if (!currentOffer) {
        throw new ConflictException(
          'No accepted offer found for this active post',
        );
      }

      const statusAtCancel: PostStatusAtCancel = post.status;
      const cancelRepo = manager.getRepository(PostCancellation);
      await cancelRepo.save(
        cancelRepo.create({
          postId,
          offerId: currentOffer.id,
          clientId: post.clientId,
          providerId: currentOffer.providerId,
          postStatusAtCancel: statusAtCancel,
          reason: trimmedReason,
          adminStatus: 'unread',
        }),
      );

      await manager
        .getRepository(Offer)
        .update({ id: currentOffer.id }, { status: 'cancelled' });

      const reopened = await this.postsService.reopen(
        manager,
        postId,
        newExpiresAtDate,
      );

      const closed = await this.chatService.closeForOffer(
        manager,
        currentOffer.id,
        'cancelled',
      );

      return {
        reopenedPost: reopened,
        acceptedOffer: currentOffer,
        postStatusAtCancel: statusAtCancel,
        closedConversation: closed,
      };
    });

    this.chatService.notifyConversationClosed(closedConversation);

    const settlementAction: 'refund_full' | 'split_50_50' =
      postStatusAtCancel === 'assigned' ? 'refund_full' : 'split_50_50';

    await this.settlementsQueue.add(
      settlementAction,
      {
        offerId: acceptedOffer.id,
        postId,
        action: settlementAction,
      },
      { jobId: `settle-${acceptedOffer.id}` },
    );

    const providerUser =
      acceptedOffer.provider ??
      (await this.usersService.findById(acceptedOffer.providerId));
    if (providerUser) {
      await this.enqueueNotificationSafe({
        type: 'post.cancelled',
        recipientUserId: acceptedOffer.providerId,
        recipientEmail: providerUser.email,
        recipientName: providerUser.fullName,
        postId,
        categoryName: reopenedPost.category?.nameEn,
        amount: Number(acceptedOffer.offeredPrice),
      });
    }

    return {
      post: this.postsService.toPostResponseDto(reopenedPost, viewer, 0),
      postStatusAtCancel,
      settlementQueued: settlementAction,
    };
  }

  async findAcceptedOfferByPostId(
    postId: string,
    manager?: EntityManager,
  ): Promise<Offer | null> {
    const repo = manager ? manager.getRepository(Offer) : this.offersRepo;
    return repo.findOne({
      where: { postId, status: 'accepted' },
      relations: { provider: true },
    });
  }

  async listCancellationsForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
    const qb = this.cancellationsRepo
      .createQueryBuilder('cancellation')
      .innerJoinAndSelect('cancellation.client', 'client')
      .innerJoinAndSelect('cancellation.provider', 'provider');

    if (filter.adminStatus) {
      qb.where('cancellation.admin_status = :adminStatus', {
        adminStatus: filter.adminStatus,
      });
    }

    const [rows, total] = await qb
      .orderBy('cancellation.createdAt', 'DESC')
      .addOrderBy('cancellation.id', 'DESC')
      .skip((filter.page - 1) * filter.limit)
      .take(filter.limit)
      .getManyAndCount();

    return {
      items: rows.map((row) => this.toModerationItem(row)),
      total,
    };
  }

  async updateCancellationModeration(
    id: string,
    adminStatus: 'reviewed' | 'action_taken',
    adminActionLog?: string,
  ): Promise<ModerationItemResponse> {
    const row = await this.cancellationsRepo.findOne({
      where: { id },
      relations: { client: true, provider: true },
    });
    if (!row) {
      throw new NotFoundException('Cancellation moderation item not found');
    }

    row.adminStatus = adminStatus;
    if (adminActionLog !== undefined) {
      row.adminActionLog = adminActionLog;
    }

    const saved = await this.cancellationsRepo.save(row);
    return this.toModerationItem(saved);
  }

  async countUnreadCancellations(): Promise<number> {
    return this.cancellationsRepo.count({ where: { adminStatus: 'unread' } });
  }

  private createDemoPaymentHold(
    postId: string,
    offerId: string,
    clientId: string,
    providerId: string,
    totalAmount: number,
  ): PaymentResponse {
    this.logger.warn(
      `Skipping external payment hold in non-production demo mode (postId=${postId}, offerId=${offerId})`,
    );
    return {
      id: randomUUID(),
      postId,
      offerId,
      clientId,
      providerId,
      totalAmount,
      providerPayoutAmount: 0,
      clientRefundAmount: 0,
      platformFeeAmount: 0,
      status: 'held',
      heldAt: new Date().toISOString(),
      settledAt: null,
    };
  }

  private async requestPaymentHold(
    payload: CreatePaymentHoldRequest,
    correlationId: string,
  ): Promise<PaymentResponse> {
    const url = `${this.paymentsCfg.paymentsServiceUrl}/internal/payments/hold`;

    for (let attempt = 1; attempt <= HOLD_MAX_ATTEMPTS; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-api-key': this.paymentsCfg.internalApiKey,
            'Idempotency-Key': `hold-${payload.offerId}`,
            'X-Correlation-Id': correlationId,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(HOLD_REQUEST_TIMEOUT_MS),
        });

        if (response.ok) {
          return (await response.json()) as PaymentResponse;
        }

        if (response.status >= 400 && response.status < 500) {
          if (response.status === 409) {
            throw new ConflictException('Payment hold conflict for offer');
          }
          if (response.status === 400) {
            throw new BadRequestException('Invalid payment hold request');
          }
          throw new BadGatewayException('Payments service rejected hold');
        }

        if (attempt < HOLD_MAX_ATTEMPTS) {
          await this.sleep(this.retryDelayMs(attempt));
          continue;
        }

        throw new BadGatewayException(
          'Payments service unavailable while creating hold',
        );
      } catch (error) {
        if (
          error instanceof ConflictException ||
          error instanceof BadRequestException ||
          error instanceof BadGatewayException ||
          error instanceof GatewayTimeoutException
        ) {
          throw error;
        }

        const isTimeout = this.isTimeoutError(error);
        if (attempt < HOLD_MAX_ATTEMPTS) {
          await this.sleep(this.retryDelayMs(attempt));
          continue;
        }

        if (isTimeout) {
          throw new GatewayTimeoutException(
            'Payments service hold request timed out',
          );
        }

        throw new BadGatewayException(
          'Payments service unavailable while creating hold',
        );
      }
    }

    throw new BadGatewayException(
      'Payments service unavailable while creating hold',
    );
  }

  private async compensateUnacceptedHold(
    offerId: string,
    postId: string,
  ): Promise<void> {
    try {
      const alreadyAccepted = await this.offersRepo.findOne({
        where: { id: offerId, status: 'accepted' },
      });
      if (alreadyAccepted) {
        return;
      }

      await this.settlementsQueue.add(
        'refund_full',
        { offerId, postId, action: 'refund_full' },
        { jobId: `settle-${offerId}` },
      );
    } catch (compensationError) {
      this.logger.error(
        `Failed to enqueue Saga refund_full compensation (offerId=${offerId}, postId=${postId})`,
        compensationError instanceof Error
          ? compensationError.stack
          : String(compensationError),
      );
    }
  }

  private retryDelayMs(attempt: number): number {
    return 200 * 2 ** (attempt - 1) + Math.floor(Math.random() * 101);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private isTimeoutError(error: unknown): boolean {
    return (
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError')
    );
  }

  private applyPostOffersSort(
    qb: ReturnType<Repository<Offer>['createQueryBuilder']>,
    sort: OfferSort,
  ): void {
    switch (sort) {
      case 'ratingDesc':
        qb.orderBy('pp.avg_rating', 'DESC', 'NULLS LAST').addOrderBy(
          'offer.id',
          'DESC',
        );
        return;
      case 'completedJobsDesc':
        qb.orderBy('pp.completed_jobs_count', 'DESC', 'NULLS LAST').addOrderBy(
          'offer.id',
          'DESC',
        );
        return;
      case 'newest':
        qb.orderBy('offer.created_at', 'DESC').addOrderBy('offer.id', 'DESC');
        return;
      case 'offeredPriceAsc':
      default:
        qb.orderBy('offer.offered_price', 'ASC').addOrderBy('offer.id', 'DESC');
    }
  }

  private async getActiveOfferCounts(
    postIds: string[],
  ): Promise<Map<string, number>> {
    if (postIds.length === 0) {
      return new Map();
    }

    const rows = await this.offersRepo
      .createQueryBuilder('offer')
      .select('offer.post_id', 'postId')
      .addSelect('COUNT(*)::int', 'count')
      .where('offer.post_id IN (:...postIds)', { postIds })
      .andWhere('offer.status IN (:...statuses)', {
        statuses: ['pending', 'accepted'],
      })
      .groupBy('offer.post_id')
      .getRawMany<{ postId: string; count: number }>();

    return new Map(rows.map((row) => [row.postId, Number(row.count)]));
  }

  private async enqueueOfferCreatedNotification(
    post: { id: string; clientId: string; category?: { nameEn?: string } },
    offer: Offer,
  ): Promise<void> {
    try {
      const client = await this.usersService.findById(post.clientId);
      if (!client) {
        return;
      }

      await this.enqueueNotificationSafe({
        type: 'offer.created',
        recipientUserId: post.clientId,
        recipientEmail: client.email,
        recipientName: client.fullName,
        postId: post.id,
        categoryName: post.category?.nameEn,
        amount: Number(offer.offeredPrice),
      });
    } catch (error) {
      this.logger.error(
        `Failed to resolve client for offer.created notification (postId=${post.id}, offerId=${offer.id})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async enqueueNotificationSafe(
    input: Omit<NotificationJob, 'eventId'>,
  ): Promise<void> {
    const eventId = randomUUID();
    try {
      await this.notificationsQueue.add(
        input.type,
        { eventId, ...input },
        { jobId: `notify-${eventId}` },
      );
    } catch (error) {
      this.logger.error(
        `Failed to enqueue ${input.type} notification (eventId=${eventId}, postId=${input.postId ?? 'none'})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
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

  private toOfferResponseDto(
    offer: Offer,
    providerUser: User,
    profile: ProviderProfile | null,
  ): OfferResponseDto {
    return {
      id: offer.id,
      postId: offer.postId,
      provider: {
        id: providerUser.id,
        fullName: providerUser.fullName,
        city: providerUser.city,
        avatarUrl: providerUser.avatarUrl,
        bio: profile?.bio ?? null,
        verificationStatus: profile?.verificationStatus ?? 'verified',
        avgRating: profile ? Number(profile.avgRating) : 0,
        completedJobsCount: profile?.completedJobsCount ?? 0,
      },
      offeredPrice: Number(offer.offeredPrice),
      note: offer.note,
      status: offer.status,
      createdAt: offer.createdAt.toISOString(),
    };
  }
}
