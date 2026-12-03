import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { PostStatus, TimingType } from '@absher/contracts';

class PostCategoryResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() nameAr: string;
  @ApiProperty() nameEn: string;
  @ApiProperty() slug: string;
  @ApiProperty() iconName: string;
  @ApiProperty() isActive: boolean;
}

export class PostResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) clientId: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  assignedProviderId: string | null;
  @ApiProperty({ type: PostCategoryResponse }) category: PostCategoryResponse;
  @ApiProperty() description: string;
  @ApiProperty() city: string;
  @ApiProperty() area: string;
  @ApiPropertyOptional({ type: String, nullable: true }) exactAddress:
    string | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) latitude:
    number | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) longitude:
    number | null;
  @ApiPropertyOptional({ type: String, nullable: true }) counterpartyPhone:
    string | null;
  @ApiProperty({ type: Number }) maxPrice: number;
  @ApiProperty({ enum: ['asap', 'scheduled'] }) timingType: TimingType;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  scheduledAt: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  expiresAt: string | null;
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
  @ApiProperty({ type: Number }) offersCount: number;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  assignedAt: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  departedAt: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  startedAt: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  completedAt: string | null;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  cancelledAt: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class PaginatedPostsResponse {
  @ApiProperty({ type: [PostResponse] }) data: PostResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}
