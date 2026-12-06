import { Injectable, NotFoundException } from '@nestjs/common';
import type { UpdateUserRequest } from './update-user.dto.js';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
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

export interface RefreshSession {
  refreshTokenHash: string | null;
  refreshTokenExpiresAt: Date | null;
}

export interface CreateUserInput extends RefreshSession {
  fullName: string;
  email: string;
  phone: string;
  city: string;
  role: 'client' | 'provider';
  passwordHash: string;
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
  ) {}

  async createAccount(
    input: CreateUserInput,
    manager: EntityManager,
  ): Promise<User> {
    const repo = manager.getRepository(User);
    return repo.save(repo.create(input));
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepo.findOneBy({ email });
  }

  async findByEmailOrPhone(email: string, phone: string): Promise<User | null> {
    return this.usersRepo.findOne({
      where: [{ email }, { phone }],
    });
  }

  async findByRefreshTokenHash(refreshTokenHash: string): Promise<User | null> {
    return this.usersRepo.findOneBy({ refreshTokenHash });
  }

  async updateRefreshSession(
    userId: string,
    session: RefreshSession,
  ): Promise<void> {
    await this.usersRepo.update(userId, session);
  }

  async updatePasswordAndRevokeSession(
    userId: string,
    passwordHash: string,
  ): Promise<boolean> {
    const result = await this.usersRepo.update(
      { id: userId },
      {
        passwordHash,
        refreshTokenHash: null,
        refreshTokenExpiresAt: null,
      },
    );
    return Boolean(result.affected);
  }

  async rotateRefreshSession(
    userId: string,
    oldHash: string,
    session: RefreshSession,
  ): Promise<boolean> {
    const result = await this.usersRepo
      .createQueryBuilder()
      .update()
      .set(session)
      .where({ id: userId, refreshTokenHash: oldHash })
      .andWhere('refresh_token_expires_at > NOW()')
      .execute();
    return Boolean(result.affected);
  }

  async clearExpiredRefreshSession(
    userId: string,
    oldHash: string,
  ): Promise<boolean> {
    // Never clear a replacement session created by a concurrent rotation.
    const result = await this.usersRepo
      .createQueryBuilder()
      .update()
      .set({ refreshTokenHash: null, refreshTokenExpiresAt: null })
      .where({ id: userId, refreshTokenHash: oldHash })
      .andWhere(
        '(refresh_token_expires_at IS NULL OR refresh_token_expires_at <= NOW())',
      )
      .execute();
    return Boolean(result.affected);
  }

  async findById(userId: string): Promise<User | null> {
    return this.usersRepo.findOneBy({ id: userId });
  }

  async getMe(userId: string): Promise<User> {
    const user = await this.findById(userId);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updateMe(userId: string, dto: UpdateUserRequest): Promise<User> {
    const fields: UpdateUserRequest = {};
    if (dto.fullName !== undefined) fields.fullName = dto.fullName;
    if (dto.city !== undefined) fields.city = dto.city;
    if (dto.avatarUrl !== undefined) fields.avatarUrl = dto.avatarUrl;
    if (Object.keys(fields).length) await this.usersRepo.update(userId, fields);
    return this.getMe(userId);
  }

  async setSuspension(userId: string, isSuspended: boolean): Promise<User> {
    const result = await this.usersRepo.update(
      { id: userId },
      isSuspended
        ? {
            isSuspended: true,
            refreshTokenHash: null,
            refreshTokenExpiresAt: null,
          }
        : { isSuspended: false },
    );
    if (!result.affected) throw new NotFoundException('User not found');
    return this.getMe(userId);
  }

  async listUsersForAdmin(filter: {
    role?: 'all' | 'client' | 'provider';
    isSuspended?: boolean;
    search?: string;
    page: number;
    limit: number;
  }): Promise<PaginatedAdminUsersResponse> {
    const query = this.usersRepo
      .createQueryBuilder('account')
      .leftJoin('provider_profiles', 'profile', 'profile.user_id = account.id')
      .addSelect('profile.verification_status', 'profile_verification_status')
      .addSelect('profile.avg_rating', 'profile_avg_rating')
      .addSelect('profile.completed_jobs_count', 'profile_completed_jobs_count')
      .where('account.role IN (:...roles)', { roles: ['client', 'provider'] });
    if (filter.role && filter.role !== 'all') {
      query.andWhere('account.role = :role', { role: filter.role });
    }
    if (filter.isSuspended !== undefined) {
      query.andWhere('account.is_suspended = :isSuspended', {
        isSuspended: filter.isSuspended,
      });
    }
    if (filter.search) {
      query.andWhere(
        '(account.full_name ILIKE :search OR account.email ILIKE :search OR account.phone ILIKE :search)',
        {
          search: `%${filter.search}%`,
        },
      );
    }
    const total = await query.clone().getCount();
    const { entities, raw } = await query
      .orderBy('account.created_at', 'DESC')
      .addOrderBy('account.id', 'DESC')
      .offset((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .getRawAndEntities<{
        profile_verification_status: VerificationStatus | null;
        profile_avg_rating: string | null;
        profile_completed_jobs_count: number | null;
      }>();
    const data = entities.map((user, index): AdminUserItemResponse => ({
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      city: user.city,
      avatarUrl: user.avatarUrl,
      isSuspended: user.isSuspended,
      verificationStatus: raw[index].profile_verification_status ?? null,
      avgRating:
        raw[index].profile_avg_rating === null
          ? null
          : Number(raw[index].profile_avg_rating),
      completedJobsCount: raw[index].profile_completed_jobs_count ?? null,
      createdAt: user.createdAt.toISOString(),
    }));
    return { data, total, page: filter.page, limit: filter.limit };
  }

  async getUserOverviewCounts(): Promise<UserOverviewCounts> {
    const counts = await this.usersRepo
      .createQueryBuilder('account')
      .select(
        "COUNT(*) FILTER (WHERE account.role IN ('client', 'provider'))",
        'totalUsers',
      )
      .addSelect(
        "COUNT(*) FILTER (WHERE account.role = 'client')",
        'clientsCount',
      )
      .addSelect(
        "COUNT(*) FILTER (WHERE account.role = 'provider')",
        'providersCount',
      )
      .addSelect(
        "COUNT(*) FILTER (WHERE account.role = 'provider' AND account.is_suspended = true)",
        'suspendedProvidersCount',
      )
      .getRawOne<{
        totalUsers: string;
        clientsCount: string;
        providersCount: string;
        suspendedProvidersCount: string;
      }>();
    return {
      totalUsers: Number(counts!.totalUsers),
      clientsCount: Number(counts!.clientsCount),
      providersCount: Number(counts!.providersCount),
      suspendedProvidersCount: Number(counts!.suspendedProvidersCount),
    };
  }
}
