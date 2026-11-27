import { Injectable, NotImplementedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { UserRole } from '@absher/common';
import type { VerificationStatus } from '@absher/contracts';
import { User } from './entities/user.entity.js';

export interface AdminUserItemResponse {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: UserRole;
  city: string;
  avatarUrl: string | null;
  isSuspended: boolean;
  verificationStatus: VerificationStatus | null;
  avgRating: number | null;
  completedJobsCount: number | null;
  createdAt: string;
}

export interface PaginatedAdminUsersResponse {
  data: AdminUserItemResponse[];
  total: number;
  page: number;
  limit: number;
}

export interface UserOverviewCounts {
  totalUsers: number;
  clientsCount: number;
  providersCount: number;
  suspendedProvidersCount: number;
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
  ) {}

  async findById(userId: string): Promise<User | null> {
    void this.usersRepo;
    void userId;
    throw new NotImplementedException('TODO(BE-2): UsersService.findById');
  }

  async setSuspension(userId: string, isSuspended: boolean): Promise<User> {
    void userId;
    void isSuspended;
    throw new NotImplementedException('TODO(BE-2): UsersService.setSuspension');
  }

  async listUsersForAdmin(filter: {
    role?: 'all' | 'client' | 'provider';
    isSuspended?: boolean;
    search?: string;
    page: number;
    limit: number;
  }): Promise<PaginatedAdminUsersResponse> {
    void filter;
    throw new NotImplementedException(
      'TODO(BE-2): UsersService.listUsersForAdmin',
    );
  }

  async getUserOverviewCounts(): Promise<UserOverviewCounts> {
    throw new NotImplementedException(
      'TODO(BE-2): UsersService.getUserOverviewCounts',
    );
  }
}
