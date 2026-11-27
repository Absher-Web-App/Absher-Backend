import { Injectable, NotImplementedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import type { VerificationStatus } from '@absher/contracts';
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
  constructor(
    @InjectRepository(ProviderProfile)
    private readonly profilesRepo: Repository<ProviderProfile>,
  ) {}

  async findByUserId(userId: string): Promise<ProviderProfile | null> {
    void this.profilesRepo;
    void userId;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.findByUserId',
    );
  }

  async findByUserIds(
    userIds: string[],
  ): Promise<Map<string, ProviderProfile>> {
    void userIds;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.findByUserIds',
    );
  }

  async updateStats(
    manager: EntityManager,
    providerId: string,
    avgRating: number,
    completedJobsCount: number,
  ): Promise<void> {
    void manager;
    void providerId;
    void avgRating;
    void completedJobsCount;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.updateStats',
    );
  }

  async isVerified(userId: string): Promise<boolean> {
    void userId;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.isVerified',
    );
  }

  async listVerifications(filter: {
    status?: string;
    page: number;
    limit: number;
  }): Promise<PaginatedProviderVerificationsResponse> {
    void filter;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.listVerifications',
    );
  }

  async getVerificationDocumentKey(userId: string): Promise<string | null> {
    void userId;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.getVerificationDocumentKey',
    );
  }

  async setVerificationResult(
    userId: string,
    status: 'verified' | 'rejected',
    rejectionReason?: string,
  ): Promise<ProviderVerificationItemResponse> {
    void userId;
    void status;
    void rejectionReason;
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.setVerificationResult',
    );
  }

  async countPendingVerifications(): Promise<number> {
    throw new NotImplementedException(
      'TODO(BE-2): ProvidersService.countPendingVerifications',
    );
  }
}
