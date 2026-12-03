import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { PostStatusAtCancel } from '@absher/contracts';
import type { PostResponseDto } from '../../posts/posts.service.js';

export class CancelReopenDto {
  @ApiProperty({
    minLength: 5,
    maxLength: 500,
    example: 'Provider did not answer my calls for 20 minutes.',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Optional new future expiry for an expired ASAP post (reopens as open if provided; closes as cancelled if omitted)',
  })
  @IsOptional()
  @IsISO8601()
  newExpiresAt?: string | null;
}

export class CancelReopenResponseDto {
  @ApiProperty({ type: Object })
  post: PostResponseDto;

  @ApiProperty({ enum: ['assigned', 'on_the_way'] })
  postStatusAtCancel: PostStatusAtCancel;

  @ApiProperty({ enum: ['refund_full', 'split_50_50'] })
  settlementQueued: 'refund_full' | 'split_50_50';
}

export class AcceptOfferResponseDto {
  @ApiProperty({ type: Object })
  post: PostResponseDto;

  @ApiProperty({ format: 'uuid' })
  acceptedOfferId: string;

  @ApiProperty({ format: 'uuid' })
  paymentHoldId: string;

  @ApiProperty({ example: 65 })
  heldAmount: number;
}
