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
import {
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ErrorResponseDto, InternalApiKeyGuard, Public } from '@absher/common';
import { CreatePaymentHoldDto } from './dto/create-payment-hold.dto.js';
import { toPaymentResponse } from './dto/payment-response.dto.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Internal')
@ApiSecurity('InternalApiKeyAuth')
@Public()
@SkipThrottle()
@UseGuards(InternalApiKeyGuard)
@Controller('internal/payments')
export class InternalPaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('hold')
  @ApiOperation({
    operationId: 'createInternalPaymentHold',
    summary: 'Internal sync escrow hold called by apps/core (blocked by Nginx)',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Deterministic key (hold-{offerId}) preventing duplicate holds',
  })
  @ApiResponse({ status: 201, description: 'Payment hold created' })
  @ApiResponse({
    status: 200,
    description: 'Existing payment hold returned via Idempotency-Key replay',
  })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  async createHold(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreatePaymentHoldDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const trimmedKey = idempotencyKey?.trim();
    if (!trimmedKey || trimmedKey.length > 255) {
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: !trimmedKey
          ? 'Idempotency-Key header is required'
          : 'Idempotency-Key header must be at most 255 characters',
        details: [
          {
            field: 'Idempotency-Key',
            message: !trimmedKey
              ? 'Idempotency-Key header must be a non-empty string'
              : 'Idempotency-Key header must be at most 255 characters',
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
