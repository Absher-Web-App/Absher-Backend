import { createHash, randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import { NOTIFICATIONS_QUEUE, type NotificationJob } from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  CreatePostRequest,
  FilterPostsQueryDto,
  MyPostsQueryDto,
  PostSort,
} from './post-requests.dto.js';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, QueryFailedError, type Repository } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import type { PostStatus, TimingType } from '@absher/contracts';
import type { CategoryResponseDto } from '../categories/categories.service.js';
import { JobPost } from './entities/job-post.entity.js';

import type { PostResponse } from './post-responses.dto.js';

// Retain the frozen helper's exported type name for sibling-module callers.
export type PostResponseDto = PostResponse;

export interface CreatePostResult {
  post: PostResponseDto;
  created: boolean;
}

function normalizeCoordinate(value: number | null | undefined): string | null {
  if (value == null) return null;
  const normalized = value === 0 ? 0 : value;
  return normalized.toFixed(6);
}

function hashCreatePostPayload(
  dto: CreatePostRequest,
  scheduledAt: Date | null,
  expiresAt: Date | null,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        categoryId: dto.categoryId.toLowerCase(),
        description: dto.description,
        city: dto.city,
        area: dto.area,
        exactAddress: dto.exactAddress ?? null,
        latitude: normalizeCoordinate(dto.latitude),
        longitude: normalizeCoordinate(dto.longitude),
        maxPrice: dto.maxPrice.toFixed(2),
        timingType: dto.timingType,
        scheduledAt: scheduledAt ? scheduledAt.toISOString() : null,
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
      }),
    )
    .digest('hex');
}

export interface AdminPostItemResponse {
  id: string;
  clientId: string;
  clientName: string;
  assignedProviderId: string | null;
  assignedProviderName: string | null;
  category: CategoryResponseDto;
  description: string;
  city: string;
  area: string;
  maxPrice: number;
  timingType: TimingType;
  status: PostStatus;
  isExpired: boolean;
  offersCount: number;
  createdAt: string;
}

export interface PaginatedAdminPostsResponse {
  data: AdminPostItemResponse[];
  total: number;
  page: number;
  limit: number;
}

export interface PostOverviewCounts {
  openPostsCount: number;
  activePostsCount: number;
  completedPostsCount: number;
  cancelledPostsCount: number;
}

@Injectable()
export class PostsService {
  private readonly logger = new Logger(PostsService.name);

  constructor(
    @InjectRepository(JobPost)
    private readonly postsRepo: Repository<JobPost>,
    private readonly categories: CategoriesService,
    private readonly users: UsersService,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
  ) {}

  async create(
    viewer: JwtPayload,
    dto: CreatePostRequest,
    idempotencyKey?: string,
  ): Promise<CreatePostResult> {
    const normalizedKey =
      idempotencyKey === undefined ? undefined : idempotencyKey.trim();
    if (normalizedKey !== undefined && !normalizedKey) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Idempotency-Key header must be a non-empty string',
        details: [
          {
            field: 'Idempotency-Key',
            message: 'Idempotency-Key header must be a non-empty string',
          },
        ],
      });
    }

    const scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : null;
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (
      (scheduledAt !== null && Number.isNaN(scheduledAt.getTime())) ||
      (expiresAt !== null && Number.isNaN(expiresAt.getTime()))
    ) {
      throw new BadRequestException(
        'Supply a valid scheduledAt or expiresAt timestamp',
      );
    }
    if (
      dto.timingType === 'asap'
        ? expiresAt === null || scheduledAt !== null
        : scheduledAt === null || expiresAt !== null
    ) {
      throw new BadRequestException(
        'Supply a future expiresAt for ASAP or a future scheduledAt for a scheduled post',
      );
    }
    if ((dto.latitude == null) !== (dto.longitude == null))
      throw new BadRequestException(
        'Latitude and longitude must be supplied together',
      );
    const client = await this.users.getMe(viewer.sub);
    if (client.isSuspended)
      throw new ForbiddenException('Account is suspended');

    const payloadHash = normalizedKey
      ? hashCreatePostPayload(dto, scheduledAt, expiresAt)
      : null;

    // Check replay before time-sensitive future checks or active-category checks
    // so slow retries of an already-committed post still succeed.
    if (normalizedKey && payloadHash) {
      const replayed = await this.findAndValidateReplay(
        client.id,
        normalizedKey,
        payloadHash,
        viewer,
      );
      if (replayed) {
        return replayed;
      }
    }

    const future = (date: Date | null) =>
      date !== null && date.getTime() > Date.now();
    if (dto.timingType === 'asap' ? !future(expiresAt) : !future(scheduledAt)) {
      throw new BadRequestException(
        'Supply a future expiresAt for ASAP or a future scheduledAt for a scheduled post',
      );
    }

    const category = await this.categories.findActiveById(dto.categoryId);
    if (!category) throw new NotFoundException('Active category not found');

    const entity = this.postsRepo.create({
      ...dto,
      clientId: client.id,
      maxPrice: dto.maxPrice.toFixed(2),
      latitude: normalizeCoordinate(dto.latitude),
      longitude: normalizeCoordinate(dto.longitude),
      exactAddress: dto.exactAddress ?? null,
      scheduledAt,
      expiresAt,
      status: 'open',
      idempotencyKey: normalizedKey ?? null,
      idempotencyPayloadHash: payloadHash,
    });

    try {
      const post = await this.postsRepo.save(entity);
      post.category = category;
      return {
        post: this.toPostResponseDto(post, viewer, 0),
        created: true,
      };
    } catch (err) {
      if (
        normalizedKey &&
        payloadHash &&
        err instanceof QueryFailedError &&
        (err.driverError as { code?: string } | undefined)?.code === '23505'
      ) {
        const replayed = await this.findAndValidateReplay(
          client.id,
          normalizedKey,
          payloadHash,
          viewer,
        );
        if (replayed) {
          return replayed;
        }
      }
      throw err;
    }
  }

  private async findAndValidateReplay(
    clientId: string,
    idempotencyKey: string,
    payloadHash: string,
    viewer: JwtPayload,
  ): Promise<CreatePostResult | null> {
    const existing = await this.postsRepo.findOne({
      where: { clientId, idempotencyKey },
      relations: { category: true, client: true, assignedProvider: true },
    });
    if (!existing) {
      return null;
    }
    if (existing.idempotencyPayloadHash !== payloadHash) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'Idempotency-Key already used with different post parameters',
      });
    }
    const counts = await this.offerCounts([existing.id]);
    return {
      post: this.toPostResponseDto(
        existing,
        viewer,
        counts.get(existing.id) ?? 0,
      ),
      created: false,
    };
  }

  async listOpen(viewer: JwtPayload, query: FilterPostsQueryDto) {
    const qb = this.feed()
      .where("post.status = 'open'")
      .andWhere('(post.expires_at IS NULL OR post.expires_at > NOW())');
    if (query.categoryId)
      qb.andWhere('post.category_id = :categoryId', {
        categoryId: query.categoryId,
      });
    if (query.city !== undefined)
      qb.andWhere('post.city = :city', { city: query.city });
    if (query.timingType)
      qb.andWhere('post.timing_type = :timingType', {
        timingType: query.timingType,
      });
    if (query.minPrice !== undefined)
      qb.andWhere('post.max_price >= :minPrice', { minPrice: query.minPrice });
    if (query.maxPrice !== undefined)
      qb.andWhere('post.max_price <= :maxPrice', { maxPrice: query.maxPrice });
    return this.page(qb, viewer, query.sort, query.limit, query.cursor, true);
  }

  async listMine(viewer: JwtPayload, query: MyPostsQueryDto) {
    const qb = this.feed().where('post.client_id = :clientId', {
      clientId: viewer.sub,
    });
    if (query.status)
      qb.andWhere('post.status = :status', { status: query.status });
    return this.page(qb, viewer, 'newest', query.limit, query.cursor);
  }

  async detail(id: string, viewer: JwtPayload): Promise<PostResponseDto> {
    const post = await this.findById(id);
    if (
      !post ||
      !(
        post.clientId === viewer.sub ||
        viewer.role === 'admin' ||
        (post.status !== 'open' && post.assignedProviderId === viewer.sub) ||
        (post.status === 'open' &&
          !this.isExpired(post) &&
          viewer.role === 'provider')
      )
    ) {
      throw new NotFoundException('Post not found');
    }
    // The URL may contain an uppercase UUID; database IDs are lowercase.
    const counts = await this.offerCounts([post.id]);
    return this.toPostResponseDto(post, viewer, counts.get(post.id) ?? 0);
  }

  async advance(
    id: string,
    viewer: JwtPayload,
    action: 'depart' | 'start',
  ): Promise<PostResponseDto> {
    const departing = action === 'depart';
    const oldStatus = departing ? 'assigned' : 'on_the_way';
    const now = new Date();
    const { response, departed } = await this.postsRepo.manager.transaction(
      async (manager) => {
        const repo = manager.getRepository(JobPost);
        const updated = await repo.update(
          { id, assignedProviderId: viewer.sub, status: oldStatus },
          departing
            ? { status: 'on_the_way', departedAt: now }
            : { status: 'in_progress', startedAt: now },
        );
        if (!updated.affected) {
          const existing = await repo.findOneBy({
            id,
            assignedProviderId: viewer.sub,
          });
          if (!existing) throw new NotFoundException('Post not found');
          throw new ConflictException('Post is not in the required state');
        }
        const current = await this.findById(id, manager);
        if (!current) throw new NotFoundException('Post not found');
        const counts = await this.offerCounts([current.id], manager);
        return {
          response: this.toPostResponseDto(
            current,
            viewer,
            counts.get(current.id) ?? 0,
          ),
          departed: departing ? current : null,
        };
      },
    );
    // Notify only after the status change is committed. A queue failure must
    // not undo the departure, so it is logged instead of returned.
    if (departed) {
      const eventId = randomUUID();
      const job: NotificationJob = {
        eventId,
        type: 'provider.departed',
        postId: departed.id,
        recipientUserId: departed.clientId,
        recipientEmail: departed.client.email,
        recipientName: departed.client.fullName,
        categoryName: departed.category.nameEn,
      };
      try {
        await this.notificationsQueue.add(job.type, job, {
          jobId: `notify-${eventId}`,
        });
      } catch (error) {
        this.logger.error(
          `Failed to enqueue ${job.type} notification (eventId=${eventId}, postId=${departed.id})`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return response;
  }

  private feed() {
    return this.postsRepo
      .createQueryBuilder('post')
      .innerJoinAndSelect('post.category', 'category')
      .leftJoinAndSelect('post.assignedProvider', 'provider');
  }

  private async page(
    qb: ReturnType<PostsService['feed']>,
    viewer: JwtPayload,
    sort: PostSort,
    limit: number,
    cursor?: string,
    publicFeed = false,
  ) {
    const field = sort === 'newest' ? 'post.created_at' : 'post.max_price';
    const direction = sort === 'maxPriceAsc' ? 'ASC' : 'DESC';
    if (cursor !== undefined) {
      const [cursorSort, value, id, ...rest] = Buffer.from(cursor, 'base64url')
        .toString()
        .split('|');
      const validValue =
        sort === 'newest'
          ? /^[0-9]{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value ?? '') &&
            !value.startsWith('0000-') &&
            Number.isFinite(Date.parse(value)) &&
            new Date(value).toISOString() === `${value.slice(0, 23)}Z`
          : /^\d{1,10}\.\d{2}$/.test(value ?? '');
      if (
        cursorSort !== sort ||
        !validValue ||
        !id ||
        !isUUID(id) ||
        rest.length
      )
        throw new BadRequestException('Invalid post cursor');
      const operator = direction === 'ASC' ? '>' : '<';
      qb.andWhere(
        `(${field} ${operator} :value OR (${field} = :value AND post.id < :id))`,
        { value, id },
      );
    }
    // Preserve PostgreSQL timestamp microseconds, which JavaScript Date truncates.
    const { entities, raw } = await qb
      .addSelect(
        `to_char(post.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        'cursor_created',
      )
      .orderBy(field, direction)
      .addOrderBy('post.id', 'DESC')
      .limit(limit + 1)
      .getRawAndEntities<{ cursor_created: string }>();
    const posts = entities.slice(0, limit);
    const counts = await this.offerCounts(posts.map(({ id }) => id));
    const data = posts.map((post) => {
      const dto = this.toPostResponseDto(
        post,
        viewer,
        counts.get(post.id) ?? 0,
      );
      if (!publicFeed) return dto;
      const {
        exactAddress: _exactAddress,
        latitude: _latitude,
        longitude: _longitude,
        counterpartyPhone: _counterpartyPhone,
        ...publicPost
      } = dto;
      return publicPost;
    });
    const last = posts.at(-1);
    const nextCursor =
      entities.length > limit && last
        ? Buffer.from(
            `${sort}|${sort === 'newest' ? raw[limit - 1].cursor_created : last.maxPrice}|${last.id}`,
          ).toString('base64url')
        : null;
    return { data, nextCursor };
  }

  private async offerCounts(
    ids: string[],
    manager: EntityManager = this.postsRepo.manager,
  ): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows: { post_id: string; count: number }[] = await manager.query(
      "SELECT post_id, COUNT(*)::int AS count FROM offers WHERE post_id = ANY($1) AND status IN ('pending', 'accepted') GROUP BY post_id",
      [ids],
    );
    return new Map(rows.map(({ post_id, count }) => [post_id, count]));
  }

  private isExpired(post: JobPost): boolean {
    return (
      post.status === 'open' &&
      post.timingType === 'asap' &&
      post.expiresAt !== null &&
      post.expiresAt.getTime() <= Date.now()
    );
  }

  async findById(
    postId: string,
    manager?: EntityManager,
  ): Promise<JobPost | null> {
    return (manager?.getRepository(JobPost) ?? this.postsRepo).findOne({
      where: { id: postId },
      relations: { category: true, client: true, assignedProvider: true },
    });
  }

  async markAssigned(
    manager: EntityManager,
    postId: string,
    providerId: string,
  ): Promise<JobPost> {
    return this.transition(
      manager,
      postId,
      ['open'],
      {
        status: 'assigned',
        assignedProviderId: providerId,
        assignedAt: new Date(),
      },
      '(expires_at IS NULL OR expires_at > NOW())',
    );
  }

  async reopen(
    manager: EntityManager,
    postId: string,
    newExpiresAt?: Date,
  ): Promise<JobPost> {
    const active: PostStatus[] = ['assigned', 'on_the_way'];
    const unassigned = {
      assignedProviderId: null,
      assignedAt: null,
      departedAt: null,
      startedAt: null,
    };
    if (newExpiresAt) {
      if (newExpiresAt.getTime() <= Date.now())
        throw new BadRequestException('New expiry must be in the future');
      return this.transition(
        manager,
        postId,
        active,
        { status: 'open', ...unassigned, expiresAt: newExpiresAt },
        "timing_type = 'asap'",
      );
    }
    // Option B: without a new expiry, reopen a post that has not expired, or
    // cancel an expired ASAP post. Both checks use database time, in the
    // caller's transaction, so they cannot race each other.
    const reopened = await this.tryTransition(
      manager,
      postId,
      active,
      { status: 'open', ...unassigned },
      '(expires_at IS NULL OR expires_at > NOW())',
    );
    const changed =
      reopened ||
      (await this.tryTransition(
        manager,
        postId,
        active,
        { status: 'cancelled', cancelledAt: new Date(), ...unassigned },
        "timing_type = 'asap' AND expires_at IS NOT NULL AND expires_at <= NOW()",
      ));
    const post = await this.findById(postId, manager);
    if (!post) throw new NotFoundException('Post not found');
    if (!changed)
      throw new ConflictException('Post is not in the required state');
    return post;
  }

  async complete(manager: EntityManager, postId: string): Promise<JobPost> {
    return this.transition(
      manager,
      postId,
      ['assigned', 'on_the_way', 'in_progress'],
      { status: 'completed', completedAt: new Date() },
    );
  }

  async cancelIfOpen(manager: EntityManager, postId: string): Promise<JobPost> {
    return this.transition(manager, postId, ['open'], {
      status: 'cancelled',
      cancelledAt: new Date(),
    });
  }

  private async transition(
    manager: EntityManager,
    id: string,
    allowed: PostStatus[],
    fields: Partial<JobPost>,
    condition?: string,
  ): Promise<JobPost> {
    const changed = await this.tryTransition(
      manager,
      id,
      allowed,
      fields,
      condition,
    );
    const post = await this.findById(id, manager);
    if (!post) throw new NotFoundException('Post not found');
    if (!changed)
      throw new ConflictException('Post is not in the required state');
    return post;
  }

  /** Runs one conditional update and reports whether it changed the post. */
  private async tryTransition(
    manager: EntityManager,
    id: string,
    allowed: PostStatus[],
    fields: Partial<JobPost>,
    condition?: string,
  ): Promise<boolean> {
    const query = manager
      .getRepository(JobPost)
      .createQueryBuilder()
      .update()
      .set(fields)
      .where('id = :id AND status IN (:...allowed)', { id, allowed });
    if (condition) query.andWhere(condition);
    return Boolean((await query.execute()).affected);
  }

  toPostResponseDto(
    post: JobPost,
    viewer: JwtPayload,
    offersCount: number,
  ): PostResponseDto {
    const active = ['assigned', 'on_the_way', 'in_progress'].includes(
      post.status,
    );
    const owner = post.clientId === viewer.sub;
    const assigned = post.assignedProviderId === viewer.sub;
    const reveal = active && (owner || assigned);
    const revealLocation = owner || (active && assigned);
    const {
      id,
      clientId,
      assignedProviderId,
      description,
      city,
      area,
      timingType,
      status,
    } = post;
    return {
      id,
      clientId,
      assignedProviderId: assignedProviderId ?? null,
      category: this.categoryResponse(post.category),
      description,
      city,
      area,
      exactAddress: revealLocation ? post.exactAddress : null,
      latitude:
        revealLocation && post.latitude != null ? Number(post.latitude) : null,
      longitude:
        revealLocation && post.longitude != null
          ? Number(post.longitude)
          : null,
      counterpartyPhone: reveal
        ? ((owner ? post.assignedProvider?.phone : post.client?.phone) ?? null)
        : null,
      maxPrice: Number(post.maxPrice),
      timingType,
      status,
      isExpired: this.isExpired(post),
      offersCount,
      scheduledAt: post.scheduledAt?.toISOString() ?? null,
      expiresAt: post.expiresAt?.toISOString() ?? null,
      assignedAt: post.assignedAt?.toISOString() ?? null,
      departedAt: post.departedAt?.toISOString() ?? null,
      startedAt: post.startedAt?.toISOString() ?? null,
      completedAt: post.completedAt?.toISOString() ?? null,
      cancelledAt: post.cancelledAt?.toISOString() ?? null,
      createdAt: post.createdAt.toISOString(),
    };
  }

  private categoryResponse({
    id,
    nameAr,
    nameEn,
    slug,
    iconName,
    isActive,
  }: JobPost['category']): CategoryResponseDto {
    return { id, nameAr, nameEn, slug, iconName, isActive };
  }

  async listPostsForAdmin(filter: {
    status?: PostStatus;
    city?: string;
    categoryId?: string;
    page: number;
    limit: number;
  }): Promise<PaginatedAdminPostsResponse> {
    const query = this.postsRepo
      .createQueryBuilder('post')
      .innerJoinAndSelect('post.category', 'category')
      .innerJoin('post.client', 'client')
      .addSelect(['client.id', 'client.fullName'])
      .leftJoin('post.assignedProvider', 'provider')
      .addSelect(['provider.id', 'provider.fullName']);
    if (filter.status) {
      query.andWhere('post.status = :status', { status: filter.status });
    }
    if (filter.city !== undefined) {
      query.andWhere('post.city = :city', { city: filter.city });
    }
    if (filter.categoryId) {
      query.andWhere('post.category_id = :categoryId', {
        categoryId: filter.categoryId,
      });
    }
    const total = await query.clone().getCount();
    const posts = await query
      .orderBy('post.created_at', 'DESC')
      .addOrderBy('post.id', 'DESC')
      .offset((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .getMany();
    const counts = await this.offerCounts(posts.map(({ id }) => id));
    const data = posts.map((post): AdminPostItemResponse => ({
      id: post.id,
      clientId: post.clientId,
      clientName: post.client.fullName,
      assignedProviderId: post.assignedProviderId ?? null,
      assignedProviderName: post.assignedProvider?.fullName ?? null,
      category: this.categoryResponse(post.category),
      description: post.description,
      city: post.city,
      area: post.area,
      maxPrice: Number(post.maxPrice),
      timingType: post.timingType,
      status: post.status,
      isExpired: this.isExpired(post),
      offersCount: counts.get(post.id) ?? 0,
      createdAt: post.createdAt.toISOString(),
    }));
    return { data, total, page: filter.page, limit: filter.limit };
  }

  async getPostOverviewCounts(): Promise<PostOverviewCounts> {
    // Counts reflect stored statuses, including expired posts still marked open.
    const counts = await this.postsRepo
      .createQueryBuilder('post')
      .select("COUNT(*) FILTER (WHERE post.status = 'open')", 'openPostsCount')
      .addSelect(
        "COUNT(*) FILTER (WHERE post.status IN ('assigned', 'on_the_way', 'in_progress'))",
        'activePostsCount',
      )
      .addSelect(
        "COUNT(*) FILTER (WHERE post.status = 'completed')",
        'completedPostsCount',
      )
      .addSelect(
        "COUNT(*) FILTER (WHERE post.status = 'cancelled')",
        'cancelledPostsCount',
      )
      .getRawOne<{
        openPostsCount: string;
        activePostsCount: string;
        completedPostsCount: string;
        cancelledPostsCount: string;
      }>();
    return {
      openPostsCount: Number(counts!.openPostsCount),
      activePostsCount: Number(counts!.activePostsCount),
      completedPostsCount: Number(counts!.completedPostsCount),
      cancelledPostsCount: Number(counts!.cancelledPostsCount),
    };
  }
}
