import { Injectable, NotImplementedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import type { JwtPayload } from '@absher/common';
import type { PostStatus, TimingType } from '@absher/contracts';
import type { CategoryResponseDto } from '../categories/categories.service.js';
import { JobPost } from './entities/job-post.entity.js';

export interface PostResponseDto {
  id: string;
  clientId: string;
  assignedProviderId: string | null;
  category: CategoryResponseDto;
  description: string;
  city: string;
  area: string;
  exactAddress: string | null;
  latitude: number | null;
  longitude: number | null;
  counterpartyPhone: string | null;
  maxPrice: number;
  timingType: TimingType;
  scheduledAt: string | null;
  expiresAt: string | null;
  status: PostStatus;
  isExpired: boolean;
  offersCount: number;
  assignedAt: string | null;
  departedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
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
  constructor(
    @InjectRepository(JobPost)
    private readonly postsRepo: Repository<JobPost>,
  ) {}

  async findById(
    postId: string,
    manager?: EntityManager,
  ): Promise<JobPost | null> {
    void this.postsRepo;
    void postId;
    void manager;
    throw new NotImplementedException('TODO(BE-2): PostsService.findById');
  }

  async markAssigned(
    manager: EntityManager,
    postId: string,
    providerId: string,
  ): Promise<JobPost> {
    void manager;
    void postId;
    void providerId;
    throw new NotImplementedException('TODO(BE-2): PostsService.markAssigned');
  }

  async reopen(
    manager: EntityManager,
    postId: string,
    newExpiresAt?: Date,
  ): Promise<JobPost> {
    void manager;
    void postId;
    void newExpiresAt;
    throw new NotImplementedException('TODO(BE-2): PostsService.reopen');
  }

  async complete(manager: EntityManager, postId: string): Promise<JobPost> {
    void manager;
    void postId;
    throw new NotImplementedException('TODO(BE-2): PostsService.complete');
  }

  async cancelIfOpen(manager: EntityManager, postId: string): Promise<JobPost> {
    void manager;
    void postId;
    throw new NotImplementedException('TODO(BE-2): PostsService.cancelIfOpen');
  }

  toPostResponseDto(
    post: JobPost,
    viewer: JwtPayload,
    offersCount: number,
  ): PostResponseDto {
    void post;
    void viewer;
    void offersCount;
    throw new NotImplementedException(
      'TODO(BE-2): PostsService.toPostResponseDto',
    );
  }

  async listPostsForAdmin(filter: {
    status?: PostStatus;
    city?: string;
    categoryId?: string;
    page: number;
    limit: number;
  }): Promise<PaginatedAdminPostsResponse> {
    void filter;
    throw new NotImplementedException(
      'TODO(BE-2): PostsService.listPostsForAdmin',
    );
  }

  async getPostOverviewCounts(): Promise<PostOverviewCounts> {
    throw new NotImplementedException(
      'TODO(BE-2): PostsService.getPostOverviewCounts',
    );
  }
}
