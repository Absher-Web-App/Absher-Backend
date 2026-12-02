import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import type { OfferStatus } from '@absher/contracts';

export const OFFER_SORT_OPTIONS = [
  'offeredPriceAsc',
  'ratingDesc',
  'completedJobsDesc',
  'newest',
] as const;

export type OfferSort = (typeof OFFER_SORT_OPTIONS)[number];

export const OFFER_STATUS_FILTER_VALUES = [
  'pending',
  'accepted',
  'rejected',
  'cancelled',
] as const satisfies readonly OfferStatus[];

export class ListPostOffersQueryDto {
  @ApiPropertyOptional({
    enum: OFFER_SORT_OPTIONS,
    default: 'offeredPriceAsc',
  })
  @IsOptional()
  @IsIn(OFFER_SORT_OPTIONS)
  sort: OfferSort = 'offeredPriceAsc';

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  page = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}

export class ListMyOffersQueryDto {
  @ApiPropertyOptional({ enum: OFFER_STATUS_FILTER_VALUES })
  @IsOptional()
  @IsIn(OFFER_STATUS_FILTER_VALUES)
  status?: OfferStatus;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  page = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}
