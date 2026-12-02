import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type {
  AdminStatus,
  ModerationItemType,
  PostStatusAtCancel,
} from '@absher/contracts';
import { AdminPaginationQueryDto } from './admin-query.dto.js';

export const MODERATION_TYPES = {
  admin_note: 'admin_note',
  cancellation: 'cancellation',
} as const;

export class ListModerationQueryDto extends AdminPaginationQueryDto {
  @ApiPropertyOptional({
    enum: ['all', 'admin_note', 'cancellation'],
    default: 'all',
  })
  @IsOptional()
  @IsIn(['all', 'admin_note', 'cancellation'])
  type: 'all' | ModerationItemType = 'all';

  @ApiPropertyOptional({ enum: ['unread', 'reviewed', 'action_taken'] })
  @IsOptional()
  @IsIn(['unread', 'reviewed', 'action_taken'])
  adminStatus?: AdminStatus;
}

export class UpdateModerationStatusDto {
  @ApiProperty({ enum: ['reviewed', 'action_taken'] })
  @IsIn(['reviewed', 'action_taken'])
  adminStatus: 'reviewed' | 'action_taken';

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminActionLog?: string | null;
}

export class ModerationItemDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['admin_note', 'cancellation'] })
  type: ModerationItemType;
  @ApiProperty({ format: 'uuid' }) postId: string;
  @ApiProperty({ format: 'uuid' }) clientId: string;
  @ApiProperty() clientName: string;
  @ApiProperty({ format: 'uuid' }) providerId: string;
  @ApiProperty() providerName: string;
  @ApiProperty() providerSuspended: boolean;
  @ApiProperty({ enum: ['assigned', 'on_the_way'], nullable: true })
  postStatusAtCancel: PostStatusAtCancel | null;
  @ApiProperty({ type: Number, nullable: true }) rating: number | null;
  @ApiProperty() text: string;
  @ApiProperty({ enum: ['unread', 'reviewed', 'action_taken'] })
  adminStatus: AdminStatus;
  @ApiProperty({ type: String, nullable: true }) adminActionLog: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class PaginatedModerationDto {
  @ApiProperty({ type: [ModerationItemDto] }) data: ModerationItemDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}
