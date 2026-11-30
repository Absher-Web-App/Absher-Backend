import { IsNumber, IsPositive, IsUUID } from 'class-validator';
import type { CreatePaymentHoldRequest } from '@absher/contracts';

export class CreatePaymentHoldDto implements CreatePaymentHoldRequest {
  @IsUUID()
  postId: string;

  @IsUUID()
  offerId: string;

  @IsUUID()
  clientId: string;

  @IsUUID()
  providerId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  totalAmount: number;
}
