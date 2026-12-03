import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { VerificationStatus } from '@absher/contracts';
import { AdminPaginationQueryDto } from './admin-query.dto.js';

const VERIFICATION_STATUSES = [
  'all',
  'pending',
  'verified',
  'rejected',
  'unverified',
] as const;

export class ListVerificationsQueryDto extends AdminPaginationQueryDto {
  @ApiPropertyOptional({ enum: VERIFICATION_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(VERIFICATION_STATUSES)
  status: (typeof VERIFICATION_STATUSES)[number] = 'pending';
}

export class ReviewVerificationDto {
  @ApiProperty({ enum: ['verified', 'rejected'] })
  @IsIn(['verified', 'rejected'])
  status: 'verified' | 'rejected';

  @ApiPropertyOptional({ minLength: 3, maxLength: 300, nullable: true })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason?: string | null;
}

export class ProviderVerificationItemDto {
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty() fullName: string;
  @ApiProperty({ format: 'email' }) email: string;
  @ApiProperty() phone: string;
  @ApiProperty() city: string;
  @ApiProperty({ type: String, nullable: true, required: false }) bio:
    string | null;
  @ApiProperty({ enum: ['unverified', 'pending', 'verified', 'rejected'] })
  verificationStatus: VerificationStatus;
  @ApiProperty() hasIdDocument: boolean;
  @ApiProperty({ type: String, nullable: true, required: false })
  verificationRejectionReason: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}

export class PaginatedProviderVerificationsDto {
  @ApiProperty({ type: [ProviderVerificationItemDto] })
  data: ProviderVerificationItemDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}
