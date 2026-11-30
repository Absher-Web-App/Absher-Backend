import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, type JwtPayload, Roles } from '@absher/common';
import { PaymentsPaginationQueryDto } from './dto/pagination-query.dto.js';
import type {
  PaginatedPaymentsResponse,
  ProviderEarningsResponse,
} from './dto/payment-response.dto.js';
import { PaymentsService } from './payments.service.js';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Roles('client')
  @Get('mine')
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
