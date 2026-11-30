import {
  IsNumber,
  IsPositive,
  IsUUID,
  Max,
  Validate,
  type ValidatorConstraintInterface,
  ValidatorConstraint,
} from 'class-validator';
import type { CreatePaymentHoldRequest } from '@absher/contracts';

@ValidatorConstraint({ name: 'maxTwoDecimalPlaces', async: false })
class MaxTwoDecimalPlacesConstraint implements ValidatorConstraintInterface {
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
    return 'totalAmount must have at most 2 decimal places';
  }
}

export class CreatePaymentHoldDto implements CreatePaymentHoldRequest {
  @IsUUID()
  postId: string;

  @IsUUID()
  offerId: string;

  @IsUUID()
  clientId: string;

  @IsUUID()
  providerId: string;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @IsPositive()
  @Max(9_999_999_999.99)
  @Validate(MaxTwoDecimalPlacesConstraint)
  totalAmount: number;
}
