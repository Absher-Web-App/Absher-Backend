import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateBy,
} from 'class-validator';
import { NoNulCharacters } from '@absher/common';
import type { PostStatus, TimingType } from '@absher/contracts';

const timingTypes = ['asap', 'scheduled'];
const postStatuses = [
  'open',
  'assigned',
  'on_the_way',
  'in_progress',
  'completed',
  'cancelled',
];
// Number('') is 0, so a blank filter must be removed before conversion.
const toOptionalNumber = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'string') return value;
  return value.trim() === '' ? undefined : Number(value);
};

export type PostSort = 'newest' | 'maxPriceDesc' | 'maxPriceAsc';

export class CreatePostRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  categoryId: string;

  @ApiProperty({ minLength: 10, maxLength: 1000 })
  @IsString()
  @Length(10, 1000)
  @NoNulCharacters()
  description: string;

  @ApiProperty({ minLength: 2, maxLength: 60 })
  @IsString()
  @Length(2, 60)
  @NoNulCharacters()
  city: string;

  @ApiProperty({ minLength: 2, maxLength: 80 })
  @IsString()
  @Length(2, 80)
  @NoNulCharacters()
  area: string;

  @ApiPropertyOptional({ type: String, maxLength: 250, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  @NoNulCharacters()
  exactAddress?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: -90,
    maximum: 90,
    nullable: true,
  })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: -180,
    maximum: 180,
    nullable: true,
  })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @ApiProperty({
    type: Number,
    minimum: 0,
    exclusiveMinimum: true,
    maximum: 9999999999.99,
  })
  @IsNumber()
  @ValidateBy({
    name: 'maxPricePrecision',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'number' && /^\d+(?:\.\d{1,2})?$/.test(String(value)),
      defaultMessage: () => 'maxPrice must have at most two decimal places',
    },
  })
  @IsPositive()
  @Max(9999999999.99)
  maxPrice: number;

  @ApiProperty({ enum: timingTypes })
  @IsIn(timingTypes)
  timingType: TimingType;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  scheduledAt?: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string | null;
}

class PostPageQuery {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;

  @ApiPropertyOptional({ type: String, maxLength: 384 })
  @IsOptional()
  @IsString()
  @MaxLength(384)
  cursor?: string;
}

export class FilterPostsQueryDto extends PostPageQuery {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @NoNulCharacters()
  city?: string;

  @ApiPropertyOptional({ enum: timingTypes })
  @IsOptional()
  @IsIn(timingTypes)
  timingType?: TimingType;

  @ApiPropertyOptional({ type: Number, minimum: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  minPrice?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0 })
  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  maxPrice?: number;

  @ApiPropertyOptional({
    enum: ['newest', 'maxPriceDesc', 'maxPriceAsc'],
    default: 'newest',
  })
  @IsOptional()
  @IsIn(['newest', 'maxPriceDesc', 'maxPriceAsc'])
  sort: PostSort = 'newest';
}

export class MyPostsQueryDto extends PostPageQuery {
  @ApiPropertyOptional({ enum: postStatuses })
  @IsOptional()
  @IsIn(postStatuses)
  status?: PostStatus;
}
