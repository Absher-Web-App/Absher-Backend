import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class CreateCategoryDto {
  @ApiProperty({ minLength: 2, maxLength: 80 })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  nameAr: string;

  @ApiProperty({ minLength: 2, maxLength: 80 })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  nameEn: string;

  @ApiProperty({ maxLength: 80, pattern: '^[a-z0-9-]+$' })
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z0-9-]+$/)
  slug: string;

  @ApiProperty({ maxLength: 40 })
  @IsString()
  @MaxLength(40)
  iconName: string;
}
