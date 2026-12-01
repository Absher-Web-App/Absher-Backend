import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { NoNulCharacters } from '@absher/common';

export class ReviewVerificationRequest {
  @ApiProperty({ enum: ['verified', 'rejected'] })
  @IsIn(['verified', 'rejected'])
  status: 'verified' | 'rejected';

  @ApiProperty({
    description: 'Opaque X-Document-Version from the viewed document response',
  })
  @Matches(/^[a-f0-9]{64}$/)
  documentVersion: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  @NoNulCharacters()
  reason?: string;
}
