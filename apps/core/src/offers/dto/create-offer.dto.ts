import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Validate,
  type ValidatorConstraintInterface,
  ValidatorConstraint,
} from 'class-validator';

@ValidatorConstraint({ name: 'offerMaxTwoDecimalPlaces', async: false })
class OfferMaxTwoDecimalPlacesConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return false;
    }
    const str = value.toString();
    if (str.includes('e-') || str.includes('E-')) {
      return false;
    }
    const decimals = str.split('.')[1];
    return !decimals || decimals.length <= 2;
  }

  defaultMessage(): string {
    return 'offeredPrice must have at most 2 decimal places';
  }
}

export class CreateOfferDto {
  @ApiProperty({ example: 65, description: 'Must be > 0 and <= post.maxPrice' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  @Max(9_999_999_999.99)
  @Validate(OfferMaxTwoDecimalPlacesConstraint)
  offeredPrice: number;

  @ApiPropertyOptional({
    maxLength: 300,
    nullable: true,
    example: 'I am 10 minutes away and bring my own supplies.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}
