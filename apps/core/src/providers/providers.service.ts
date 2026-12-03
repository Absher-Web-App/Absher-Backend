import { randomUUID } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { uploadConfig } from '../config/upload.config.js';
import {
  verificationImageExtension,
  type VerificationImage,
} from './verification-image.js';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { In, type EntityManager, type Repository } from 'typeorm';
import {
  NOTIFICATIONS_QUEUE,
  type NotificationJob,
  type VerificationStatus,
} from '@absher/contracts';
import { ProviderProfile } from './entities/provider-profile.entity.js';

export interface ProviderVerificationItemResponse {
  userId: string;
  fullName: string;
  email: string;
  phone: string;
  city: string;
  bio: string | null;
  verificationStatus: VerificationStatus;
  hasIdDocument: boolean;
  verificationRejectionReason: string | null;
  updatedAt: string;
}

export interface PaginatedProviderVerificationsResponse {
  data: ProviderVerificationItemResponse[];
  total: number;
  page: number;
  limit: number;
}

@Injectable()
export class ProvidersService {
  private readonly logger = new Logger(ProvidersService.name);

  constructor(
    @InjectRepository(ProviderProfile)
    private readonly profilesRepo: Repository<ProviderProfile>,
    @Inject(uploadConfig.KEY)
    private readonly upload: ConfigType<typeof uploadConfig>,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<NotificationJob>,
  ) {}

  async createInitialProfile(
    userId: string,
    bio: string | null,
    manager: EntityManager,
  ): Promise<void> {
    await manager.getRepository(ProviderProfile).insert({
      userId,
      bio,
      verificationStatus: 'unverified',
    });
  }

  async submitVerification(
    userId: string,
    file?: VerificationImage,
  ): Promise<ProviderProfile> {
    if (file && file.buffer.length > this.upload.maxFileSizeBytes) {
      throw new PayloadTooLargeException(
        'Verification image must not exceed 5 MB',
      );
    }
    const extension = verificationImageExtension(file);
    const key = `${randomUUID()}.${extension}`;
    const path = join(this.upload.verificationDir, key);
    let previous: string | null = null;
    let wroteFile = false;
    try {
      await this.profilesRepo.manager.transaction(async (manager) => {
        const repo = manager.getRepository(ProviderProfile);
        const profile = await repo.findOne({
          where: { userId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!profile) throw new NotFoundException('Provider not found');
        if (profile.verificationStatus === 'verified')
          throw new ConflictException('Provider already verified');
        await mkdir(this.upload.verificationDir, {
          recursive: true,
          mode: 0o700,
        });
        const handle = await open(path, 'wx', 0o600);
        wroteFile = true;
        try {
          await handle.writeFile(file!.buffer);
        } finally {
          await handle.close();
        }
        previous = profile.idDocumentUrl;
        await repo.update(
          { userId },
          {
            idDocumentUrl: key,
            verificationStatus: 'pending',
            verificationRejectionReason: null,
          },
        );
      });
    } catch (error) {
      if (wroteFile) await this.removePreviousDocument(key);
      throw error;
    }
    if (previous) await this.removePreviousDocument(previous);
    return this.getProfile(userId);
  }

  private async removePreviousDocument(key: string): Promise<void> {
    if (
      !/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(key) ||
      basename(key) !== key
    )
      return;
    try {
      await rm(join(this.upload.verificationDir, key), { force: true });
    } catch {
      this.logger.warn('Could not delete an unused verification image');
    }
  }

  async findByUserId(userId: string): Promise<ProviderProfile | null> {
    return this.profilesRepo.findOneBy({ userId });
  }

  async getProfile(userId: string): Promise<ProviderProfile> {
    const profile = await this.profilesRepo.findOne({
      where: { userId },
      relations: { user: true },
    });
    if (!profile) throw new NotFoundException('Provider not found');
    return profile;
  }

  async updateBio(
    userId: string,
    bio: string | null | undefined,
  ): Promise<ProviderProfile> {
    if (bio !== undefined) await this.profilesRepo.update({ userId }, { bio });
    return this.getProfile(userId);
  }

  async findByUserIds(
    userIds: string[],
  ): Promise<Map<string, ProviderProfile>> {
    if (userIds.length === 0) return new Map();
    const profiles = await this.profilesRepo.findBy({ userId: In(userIds) });
    return new Map(profiles.map((profile) => [profile.userId, profile]));
  }

  async updateStats(
    manager: EntityManager,
    providerId: string,
    avgRating: number,
    completedJobsCount: number,
  ): Promise<void> {
    await manager.getRepository(ProviderProfile).update(
      { userId: providerId },
      {
        avgRating: avgRating.toFixed(2),
        completedJobsCount,
      },
    );
  }

  async isVerified(userId: string): Promise<boolean> {
    return this.profilesRepo.existsBy({
      userId,
      verificationStatus: 'verified',
    });
  }

  async listVerifications(filter: {
    status?: string;
    page: number;
    limit: number;
  }): Promise<PaginatedProviderVerificationsResponse> {
    const status = filter.status ?? 'pending';
    if (
      !['all', 'pending', 'verified', 'rejected', 'unverified'].includes(status)
    ) {
      throw new BadRequestException('Invalid verification status');
    }
    const [profiles, total] = await this.profilesRepo.findAndCount({
      where:
        status === 'all'
          ? {}
          : { verificationStatus: status as VerificationStatus },
      relations: { user: true },
      order: { updatedAt: 'DESC', id: 'DESC' },
      skip: (filter.page - 1) * filter.limit,
      take: filter.limit,
    });
    return {
      data: profiles.map((profile) => this.toVerificationItem(profile)),
      total,
      page: filter.page,
      limit: filter.limit,
    };
  }

  async getVerificationDocumentKey(userId: string): Promise<string | null> {
    const profile = await this.findByUserId(userId);
    return profile?.idDocumentUrl ?? null;
  }

  async setVerificationResult(
    userId: string,
    status: 'verified' | 'rejected',
    rejectionReason?: string,
  ): Promise<ProviderVerificationItemResponse> {
    const reason = rejectionReason?.trim();
    if (status === 'rejected' && !reason) {
      throw new BadRequestException('A rejection reason is required');
    }

    const updated = await this.profilesRepo.manager.transaction(
      async (manager) => {
        const repo = manager.getRepository(ProviderProfile);
        const profile = await repo.findOne({
          where: { userId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!profile) throw new NotFoundException('Provider not found');
        if (status === 'verified' && !profile.idDocumentUrl) {
          throw new ConflictException('An uploaded ID document is required');
        }
        await repo.update(
          { userId },
          {
            verificationStatus: status,
            verificationRejectionReason: status === 'rejected' ? reason! : null,
          },
        );
        const reviewed = await repo.findOne({
          where: { userId },
          relations: { user: true },
        });
        if (!reviewed) throw new NotFoundException('Provider not found');
        return reviewed;
      },
    );

    // Notify only after the change is committed. A queue failure must not undo
    // the review, so it is logged instead of returned to the caller.
    const eventId = randomUUID();
    const job: NotificationJob = {
      eventId,
      type: 'provider.verification_updated',
      recipientUserId: updated.userId,
      recipientEmail: updated.user.email,
      recipientName: updated.user.fullName,
      verificationStatus: status,
      ...(status === 'rejected' ? { rejectionReason: reason } : {}),
    };
    try {
      await this.notificationsQueue.add(job.type, job, {
        jobId: `notify-${eventId}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnFail: false,
      });
    } catch (error) {
      this.logger.error(
        `Failed to enqueue ${job.type} notification (eventId=${eventId})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    return this.toVerificationItem(updated);
  }

  async countPendingVerifications(): Promise<number> {
    return this.profilesRepo.countBy({ verificationStatus: 'pending' });
  }

  private toVerificationItem(
    profile: ProviderProfile,
  ): ProviderVerificationItemResponse {
    return {
      userId: profile.userId,
      fullName: profile.user.fullName,
      email: profile.user.email,
      phone: profile.user.phone,
      city: profile.user.city,
      bio: profile.bio,
      verificationStatus: profile.verificationStatus,
      hasIdDocument: Boolean(profile.idDocumentUrl),
      verificationRejectionReason: profile.verificationRejectionReason,
      updatedAt: profile.updatedAt.toISOString(),
    };
  }
}
