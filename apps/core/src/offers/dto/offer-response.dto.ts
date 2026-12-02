import { ApiProperty } from '@nestjs/swagger';
import type { OfferStatus, VerificationStatus } from '@absher/contracts';
import type { PostResponseDto } from '../../posts/posts.service.js';

export class OfferProviderSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  fullName: string;

  @ApiProperty()
  city: string;

  @ApiProperty({ type: String, nullable: true })
  avatarUrl: string | null;

  @ApiProperty({ type: String, nullable: true })
  bio: string | null;

  @ApiProperty({
    enum: ['unverified', 'pending', 'verified', 'rejected'],
  })
  verificationStatus: VerificationStatus;

  @ApiProperty({ example: 4.85 })
  avgRating: number;

  @ApiProperty({ example: 24 })
  completedJobsCount: number;
}

export class OfferResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  postId: string;

  @ApiProperty({ type: () => OfferProviderSummaryDto })
  provider: OfferProviderSummaryDto;

  @ApiProperty({ example: 65 })
  offeredPrice: number;

  @ApiProperty({ type: String, nullable: true })
  note: string | null;

  @ApiProperty({ enum: ['pending', 'accepted', 'rejected', 'cancelled'] })
  status: OfferStatus;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class MyOfferResponseDto extends OfferResponseDto {
  @ApiProperty({ type: Object })
  post: PostResponseDto;
}

export class PaginatedOffersResponseDto {
  @ApiProperty({ type: () => [OfferResponseDto] })
  data: OfferResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;
}

export class PaginatedMyOffersResponseDto {
  @ApiProperty({ type: () => [MyOfferResponseDto] })
  data: MyOfferResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;
}
