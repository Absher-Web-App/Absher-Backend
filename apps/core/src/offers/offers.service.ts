import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  NotImplementedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, type EntityManager, type Repository } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import {
  type AdminStatus,
  type ModerationItemResponse,
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
} from '@absher/contracts';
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
import { Offer } from './entities/offer.entity.js';
import { PostCancellation } from './entities/post-cancellation.entity.js';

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
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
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

  async findAcceptedOfferByPostId(
    postId: string,
    manager?: EntityManager,
  ): Promise<Offer | null> {
    void postId;
    void manager;
    throw new NotImplementedException(
      'TODO(BE-3): OffersService.findAcceptedOfferByPostId',
    );
  }

  async listCancellationsForAdmin(filter: {
    adminStatus?: AdminStatus;
    page: number;
    limit: number;
  }): Promise<{ items: ModerationItemResponse[]; total: number }> {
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
    const eventId = randomUUID();
    try {
      const client = await this.usersService.findById(post.clientId);
      if (!client) {
        return;
      }

      const payload: NotificationJob = {
        eventId,
        type: 'offer.created',
        recipientUserId: post.clientId,
        recipientEmail: client.email,
        recipientName: client.fullName,
        postId: post.id,
        categoryName: post.category?.nameEn,
        amount: Number(offer.offeredPrice),
      };

      await this.notificationsQueue.add('offer.created', payload, {
        jobId: `notify-${eventId}`,
      });
    } catch (error) {
      this.logger.error(
        `Failed to enqueue offer.created notification (eventId=${eventId}, postId=${post.id}, offerId=${offer.id})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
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
