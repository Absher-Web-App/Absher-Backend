import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsUrl, Length, ValidateIf } from 'class-validator';
import { NoNulCharacters } from '@absher/common';

export class UpdateUserRequest {
  @ApiPropertyOptional({ minLength: 2, maxLength: 100 })
  @ValidateIf((_dto, value: unknown) => value !== undefined)
  @IsString()
  @Length(2, 100)
  @NoNulCharacters()
  fullName?: string;

  @ApiPropertyOptional({ minLength: 2, maxLength: 60 })
  @ValidateIf((_dto, value: unknown) => value !== undefined)
  @IsString()
  @Length(2, 60)
  @NoNulCharacters()
  city?: string;

  @ApiPropertyOptional({ type: String, format: 'uri', nullable: true })
  @ValidateIf((_dto, value: unknown) => value !== undefined && value !== null)
  @IsUrl({ require_protocol: true })
  @NoNulCharacters()
  avatarUrl?: string | null;
}
