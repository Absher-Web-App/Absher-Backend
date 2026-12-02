import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CompletePostDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1000,
    nullable: true,
    description:
      'Strictly visible to Admin only; never shown to providers or other clients',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  privateNote?: string | null;
}

export class CompletePostResponseDto {
  @ApiProperty({ format: 'uuid' })
  postId: string;

  @ApiProperty({ enum: ['completed'] })
  status: 'completed';

  @ApiProperty({ minimum: 1, maximum: 5 })
  rating: number;

  @ApiProperty({ example: true })
  paymentReleaseQueued: boolean;

  @ApiProperty({ format: 'date-time' })
  completedAt: string;
}
