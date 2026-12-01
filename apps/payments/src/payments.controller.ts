import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  ErrorResponseDto,
  type JwtPayload,
  Roles,
  ThrottleFailClosed,
} from '@absher/common';
import { PaymentsPaginationQueryDto } from './dto/pagination-query.dto.js';
import type {
  PaginatedPaymentsResponse,
  ProviderEarningsResponse,
} from './dto/payment-response.dto.js';
import { PaymentsService } from './payments.service.js';

@ApiTags('Payments')
@ApiBearerAuth()
@ThrottleFailClosed()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Roles('client')
  @Get('mine')
  @ApiOperation({
    operationId: 'listMyPayments',
    summary: "List current Client's payment holds, refunds, and releases",
  })
  @ApiResponse({ status: 200, description: 'Paginated client payments' })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  listMyPayments(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaymentsPaginationQueryDto,
  ): Promise<PaginatedPaymentsResponse> {
    return this.paymentsService.listClientPayments(
      user.sub,
      query.page,
      query.limit,
    );
  }

  @Roles('provider')
  @Get('earnings')
  @ApiOperation({
    operationId: 'getMyEarnings',
    summary: "Get current Provider's earnings summary and payout history",
  })
  @ApiResponse({
    status: 200,
    description: 'Aggregated total earnings plus paginated payout records',
  })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  getMyEarnings(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaymentsPaginationQueryDto,
  ): Promise<ProviderEarningsResponse> {
    return this.paymentsService.getProviderEarnings(
      user.sub,
      query.page,
      query.limit,
    );
  }
}
