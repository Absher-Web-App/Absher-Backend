import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpStatus,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { InternalApiKeyGuard, Public } from '@absher/common';
import { CreatePaymentHoldDto } from './dto/create-payment-hold.dto.js';
import { toPaymentResponse } from './dto/payment-response.dto.js';
import { PaymentsService } from './payments.service.js';

@Public()
@UseGuards(InternalApiKeyGuard)
@Controller('internal/payments')
export class InternalPaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('hold')
  async createHold(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreatePaymentHoldDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const trimmedKey = idempotencyKey?.trim();
    if (!trimmedKey) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Idempotency-Key header is required',
        details: [
          {
            field: 'Idempotency-Key',
            message: 'Idempotency-Key header must be a non-empty string',
          },
        ],
      });
    }

    const { payment, created } = await this.paymentsService.createHold(
      dto,
      trimmedKey,
    );
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return toPaymentResponse(payment);
  }
}
