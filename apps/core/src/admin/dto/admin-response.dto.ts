import { ApiProperty } from '@nestjs/swagger';
import type { UserRole } from '@absher/common';
import type {
  PostStatus,
  TimingType,
  VerificationStatus,
} from '@absher/contracts';
import { CategoryResponse } from '../../categories/dto/category-response.dto.js';

export class AdminCategoriesResponse {
  @ApiProperty({ type: [CategoryResponse] })
  data: CategoryResponse[];
}

export class AdminOverviewResponse {
  @ApiProperty() totalUsers: number;
  @ApiProperty() clientsCount: number;
  @ApiProperty() providersCount: number;
  @ApiProperty() suspendedProvidersCount: number;
  @ApiProperty() openPostsCount: number;
  @ApiProperty() activePostsCount: number;
  @ApiProperty() completedPostsCount: number;
  @ApiProperty() cancelledPostsCount: number;
  @ApiProperty() unreadModerationCount: number;
  @ApiProperty() pendingVerificationsCount: number;
}

export class AdminUserItemDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ format: 'email' }) email: string;
  @ApiProperty() phone: string;
  @ApiProperty({ enum: ['client', 'provider', 'admin'] }) role: UserRole;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, nullable: true }) avatarUrl: string | null;
  @ApiProperty() isSuspended: boolean;
  @ApiProperty({
    enum: ['unverified', 'pending', 'verified', 'rejected'],
    nullable: true,
  })
  verificationStatus: VerificationStatus | null;
  @ApiProperty({ type: Number, nullable: true }) avgRating: number | null;
  @ApiProperty({ type: Number, nullable: true }) completedJobsCount:
    number | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class PaginatedAdminUsersDto {
  @ApiProperty({ type: [AdminUserItemDto] }) data: AdminUserItemDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}

export class AdminPostItemDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) clientId: string;
  @ApiProperty() clientName: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  assignedProviderId: string | null;
  @ApiProperty({ type: String, nullable: true }) assignedProviderName:
    string | null;
  @ApiProperty({ type: CategoryResponse }) category: CategoryResponse;
  @ApiProperty() description: string;
  @ApiProperty() city: string;
  @ApiProperty() area: string;
  @ApiProperty() maxPrice: number;
  @ApiProperty({ enum: ['asap', 'scheduled'] }) timingType: TimingType;
  @ApiProperty({
    enum: [
      'open',
      'assigned',
      'on_the_way',
      'in_progress',
      'completed',
      'cancelled',
    ],
  })
  status: PostStatus;
  @ApiProperty() isExpired: boolean;
  @ApiProperty() offersCount: number;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class PaginatedAdminPostsDto {
  @ApiProperty({ type: [AdminPostItemDto] }) data: AdminPostItemDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}

export class SuspendedUserResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ format: 'email' }) email: string;
  @ApiProperty() phone: string;
  @ApiProperty({ enum: ['client', 'provider', 'admin'] }) role: UserRole;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, format: 'uri', nullable: true }) avatarUrl:
    string | null;
  @ApiProperty() isSuspended: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}
