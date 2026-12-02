import { randomUUID } from 'node:crypto';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import {
  basename,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import {
  NOTIFICATIONS_QUEUE,
  type ModerationItemResponse,
  type ModerationItemType,
  type NotificationJob,
} from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import type { CategoryResponseDto } from '../categories/categories.service.js';
import { uploadConfig } from '../config/upload.config.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  AdminPostsQueryDto,
  AdminUsersQueryDto,
} from './dto/admin-query.dto.js';
import type {
  AdminOverviewResponse,
  PaginatedAdminPostsDto,
  PaginatedAdminUsersDto,
  SuspendedUserResponseDto,
} from './dto/admin-response.dto.js';
import type { SuspendUserDto } from './dto/suspend-user.dto.js';
import type {
  ListVerificationsQueryDto,
  PaginatedProviderVerificationsDto,
  ProviderVerificationItemDto,
  ReviewVerificationDto,
} from './dto/verification.dto.js';
import type {
  ListModerationQueryDto,
  ModerationItemDto,
  PaginatedModerationDto,
  UpdateModerationStatusDto,
} from './dto/moderation.dto.js';

function isWithinDirectory(directory: string, file: string): boolean {
  const pathFromDirectory = relative(directory, file);
  return (
    pathFromDirectory !== '' &&
    pathFromDirectory !== '..' &&
    !pathFromDirectory.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromDirectory)
  );
}

function toVerificationItem(
  item: ProviderVerificationItemDto,
): ProviderVerificationItemDto {
  const {
    userId,
    fullName,
    email,
    phone,
    city,
    bio,
    verificationStatus,
    hasIdDocument,
    verificationRejectionReason,
    updatedAt,
  } = item;
  return {
    userId,
    fullName,
    email,
    phone,
    city,
    bio,
    verificationStatus,
    hasIdDocument,
    verificationRejectionReason,
    updatedAt,
  };
}

function toModerationItem(item: ModerationItemResponse): ModerationItemDto {
  const {
    id,
    type,
    postId,
    clientId,
    clientName,
    providerId,
    providerName,
    providerSuspended,
    postStatusAtCancel,
    rating,
    text,
    adminStatus,
    adminActionLog,
    createdAt,
  } = item;
  return {
    id,
    type,
    postId,
    clientId,
    clientName,
    providerId,
    providerName,
    providerSuspended,
    postStatusAtCancel,
    rating,
    text,
    adminStatus,
    adminActionLog,
    createdAt,
  };
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly categories: CategoriesService,
    private readonly users: UsersService,
    private readonly posts: PostsService,
    private readonly providers: ProvidersService,
    private readonly offers: OffersService,
    private readonly reviews: ReviewsService,
    @Inject(uploadConfig.KEY)
    private readonly uploadCfg: ConfigType<typeof uploadConfig>,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
  ) {}

  async listCategories(): Promise<{ data: CategoryResponseDto[] }> {
    return { data: await this.categories.findAllForAdmin() };
  }

  async getOverview(): Promise<AdminOverviewResponse> {
    const [
      users,
      posts,
      pendingVerificationsCount,
      unreadCancellations,
      unreadAdminNotes,
    ] = await Promise.all([
      this.users.getUserOverviewCounts(),
      this.posts.getPostOverviewCounts(),
      this.providers.countPendingVerifications(),
      this.offers.countUnreadCancellations(),
      this.reviews.countUnreadAdminNotes(),
    ]);
    return {
      ...users,
      ...posts,
      unreadModerationCount: unreadCancellations + unreadAdminNotes,
      pendingVerificationsCount,
    };
  }

  async listUsers(query: AdminUsersQueryDto): Promise<PaginatedAdminUsersDto> {
    const result = await this.users.listUsersForAdmin({
      role: query.role ?? 'all',
      isSuspended: query.isSuspended,
      search: query.search,
      page: query.page,
      limit: query.limit,
    });
    return {
      data: result.data.map((user) => ({
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        role: user.role,
        city: user.city,
        avatarUrl: user.avatarUrl,
        isSuspended: user.isSuspended,
        verificationStatus: user.verificationStatus,
        avgRating: user.avgRating,
        completedJobsCount: user.completedJobsCount,
        createdAt: user.createdAt,
      })),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  async listPosts(query: AdminPostsQueryDto): Promise<PaginatedAdminPostsDto> {
    const result = await this.posts.listPostsForAdmin({
      status: query.status,
      city: query.city,
      categoryId: query.categoryId,
      page: query.page,
      limit: query.limit,
    });
    return {
      data: result.data.map((post) => ({
        id: post.id,
        clientId: post.clientId,
        clientName: post.clientName,
        assignedProviderId: post.assignedProviderId,
        assignedProviderName: post.assignedProviderName,
        category: post.category,
        description: post.description,
        city: post.city,
        area: post.area,
        maxPrice: post.maxPrice,
        timingType: post.timingType,
        status: post.status,
        isExpired: post.isExpired,
        offersCount: post.offersCount,
        createdAt: post.createdAt,
      })),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  async setUserSuspension(
    targetUserId: string,
    adminId: string,
    dto: SuspendUserDto,
  ): Promise<SuspendedUserResponseDto> {
    if (targetUserId === adminId) {
      throw new ForbiddenException('Admins cannot suspend themselves');
    }
    const user = await this.users.setSuspension(targetUserId, dto.isSuspended);
    this.logger.log({
      event: 'admin.user_suspension',
      adminId,
      targetUserId,
      isSuspended: dto.isSuspended,
      reason: dto.reason ?? null,
    });
    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      city: user.city,
      avatarUrl: user.avatarUrl,
      isSuspended: user.isSuspended,
      createdAt: user.createdAt.toISOString(),
    };
  }

  async listVerifications(
    query: ListVerificationsQueryDto,
  ): Promise<PaginatedProviderVerificationsDto> {
    const result = await this.providers.listVerifications({
      status: query.status,
      page: query.page,
      limit: query.limit,
    });
    return {
      data: result.data.map(toVerificationItem),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  async getVerificationDocument(
    userId: string,
  ): Promise<{ file: StreamableFile; contentType: string }> {
    const fileKey = await this.providers.getVerificationDocumentKey(userId);
    if (!fileKey)
      throw new NotFoundException('Verification document not found');

    const safeName = basename(fileKey);
    if (
      safeName !== fileKey ||
      !/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(safeName)
    ) {
      throw new NotFoundException('Verification document not found');
    }
    const contentType =
      extname(safeName).toLowerCase() === '.png'
        ? 'image/png'
        : extname(safeName).toLowerCase() === '.webp'
          ? 'image/webp'
          : 'image/jpeg';
    const directory = resolve(this.uploadCfg.verificationDir);
    const fullPath = resolve(directory, safeName);
    if (!isWithinDirectory(directory, fullPath)) {
      throw new NotFoundException('Verification document not found');
    }
    let handle: FileHandle | undefined;
    try {
      const realDirectory = await realpath(directory);
      const actualPath = await realpath(fullPath);
      if (!isWithinDirectory(realDirectory, actualPath)) {
        throw new NotFoundException('Verification document not found');
      }
      // Opening before returning the response catches disappearance here.
      // Directory permissions remain essential: this does not eliminate all
      // races between canonical-path validation and opening the file.
      handle = await open(actualPath, 'r');
      const info = await handle.stat();
      if (!info.isFile()) {
        throw new NotFoundException('Verification document not found');
      }
      const stream = handle.createReadStream({ autoClose: true });
      handle = undefined; // The stream owns and closes the descriptor now.
      return { file: new StreamableFile(stream), contentType };
    } catch (error) {
      if (handle) await handle.close();
      if (
        (error as NodeJS.ErrnoException).code === 'ENOENT' ||
        error instanceof NotFoundException
      ) {
        throw new NotFoundException('Verification document not found');
      }
      throw error;
    }
  }

  async reviewVerification(
    userId: string,
    dto: ReviewVerificationDto,
  ): Promise<ProviderVerificationItemDto> {
    const reason = dto.reason?.trim();
    if (dto.status === 'rejected' && (!reason || reason.length < 3)) {
      throw new BadRequestException(
        'A rejection reason of at least 3 characters is required',
      );
    }
    if (dto.status === 'verified') {
      const profile = await this.providers.findByUserId(userId);
      if (!profile) throw new NotFoundException('Provider not found');
      if (!profile.idDocumentUrl) {
        throw new ConflictException('An uploaded ID document is required');
      }
    }

    const updated = await this.providers.setVerificationResult(
      userId,
      dto.status,
      dto.status === 'rejected' ? reason : undefined,
    );
    const result = toVerificationItem(updated);
    const eventId = `verify-${randomUUID()}`;
    try {
      await this.notificationsQueue.add(
        'provider.verification_updated',
        {
          eventId,
          type: 'provider.verification_updated',
          recipientUserId: userId,
          recipientEmail: updated.email,
          recipientName: updated.fullName,
          verificationStatus: updated.verificationStatus as
            'verified' | 'rejected',
          rejectionReason: updated.verificationRejectionReason ?? undefined,
        } satisfies NotificationJob,
        {
          jobId: `notify-${eventId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnFail: false,
        },
      );
    } catch (error) {
      this.logger.error({
        event: 'provider.verification_notification_enqueue_failed',
        eventId,
        userId,
        verificationStatus: result.verificationStatus,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return result;
  }

  async listModerationItems(
    query: ListModerationQueryDto,
  ): Promise<PaginatedModerationDto> {
    const { type, adminStatus, page, limit } = query;
    if (type === 'admin_note' || type === 'cancellation') {
      const result =
        type === 'admin_note'
          ? await this.reviews.listAdminNotesForAdmin({
              adminStatus,
              page,
              limit,
            })
          : await this.offers.listCancellationsForAdmin({
              adminStatus,
              page,
              limit,
            });
      return {
        data: result.items.map(toModerationItem),
        total: result.total,
        page,
        limit,
      };
    }

    const requestedPrefix = page * limit;
    if (requestedPrefix > 1000) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'page * limit must not exceed 1000 when type=all',
        details: [
          {
            field: 'page',
            message: 'page * limit must not exceed 1000 when type=all',
          },
        ],
      });
    }
    const windowSize = Math.min(requestedPrefix, 1000);
    const [cancellations, notes] = await Promise.all([
      this.offers.listCancellationsForAdmin({
        adminStatus,
        page: 1,
        limit: windowSize,
      }),
      this.reviews.listAdminNotesForAdmin({
        adminStatus,
        page: 1,
        limit: windowSize,
      }),
    ]);
    const data = [...cancellations.items, ...notes.items]
      .sort(
        (a, b) =>
          Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
          b.id.localeCompare(a.id),
      )
      .slice((page - 1) * limit, page * limit)
      .map(toModerationItem);
    return {
      data,
      total: cancellations.total + notes.total,
      page,
      limit,
    };
  }

  async updateModerationStatus(
    type: ModerationItemType,
    id: string,
    dto: UpdateModerationStatusDto,
  ): Promise<ModerationItemDto> {
    const result =
      type === 'admin_note'
        ? await this.reviews.updateAdminNoteModeration(
            id,
            dto.adminStatus,
            dto.adminActionLog ?? undefined,
          )
        : await this.offers.updateCancellationModeration(
            id,
            dto.adminStatus,
            dto.adminActionLog ?? undefined,
          );
    return toModerationItem(result);
  }
}
