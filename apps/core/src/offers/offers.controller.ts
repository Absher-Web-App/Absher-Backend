import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  CurrentUser,
  ErrorResponseDto,
  type JwtPayload,
  Roles,
} from '@absher/common';
import type { PostResponseDto } from '../posts/posts.service.js';
import { CreateOfferDto } from './dto/create-offer.dto.js';
import {
  ListMyOffersQueryDto,
  ListPostOffersQueryDto,
} from './dto/offer-query.dto.js';
import {
  OfferResponseDto,
  PaginatedMyOffersResponseDto,
  PaginatedOffersResponseDto,
} from './dto/offer-response.dto.js';
import {
  AcceptOfferResponseDto,
  CancelReopenDto,
  CancelReopenResponseDto,
} from './dto/settlement-offer.dto.js';
import { OffersService } from './offers.service.js';

// Uses root @Controller() so BE-3 mounts explicit subpaths without modifying posts.controller.ts:
// posts/:id/cancel, posts/:id/offers, offers/mine,
// posts/:id/offers/:offerId/decline, posts/:id/offers/:offerId/accept,
// posts/:id/cancel-and-reopen
@ApiBearerAuth()
@Controller()
export class OffersController {
  constructor(private readonly offersService: OffersService) {}

  @ApiTags('Posts')
  @Roles('client')
  @Post('posts/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelOpenPost',
    summary: 'Permanently cancel an open post',
  })
  @ApiOkResponse({ description: 'Post cancelled and pending offers rejected' })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  cancelOpenPost(
    @Param('id', ParseUUIDPipe) postId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<PostResponseDto> {
    return this.offersService.cancelOpenPost(postId, user);
  }

  @ApiTags('Offers')
  @Roles('provider')
  @Post('posts/:id/offers')
  @ApiOperation({
    operationId: 'createOffer',
    summary: 'Submit a price offer on an open post',
  })
  @ApiCreatedResponse({
    type: OfferResponseDto,
    headers: {
      Location: {
        description: 'URI of the offers collection for this post',
        schema: { type: 'string' },
      },
    },
  })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  async createOffer(
    @Param('id', ParseUUIDPipe) postId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateOfferDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OfferResponseDto> {
    const created = await this.offersService.createOffer(postId, user, dto);
    res.setHeader('Location', `/v1/posts/${postId}/offers`);
    return created;
  }

  @ApiTags('Offers')
  @Roles('client')
  @Get('posts/:id/offers')
  @ApiOperation({
    operationId: 'listPostOffers',
    summary: "List incoming offers on a Client's post",
  })
  @ApiOkResponse({ type: PaginatedOffersResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  listPostOffers(
    @Param('id', ParseUUIDPipe) postId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ListPostOffersQueryDto,
  ): Promise<PaginatedOffersResponseDto> {
    return this.offersService.listPostOffers(postId, user, query);
  }

  @ApiTags('Offers')
  @Roles('provider')
  @Get('offers/mine')
  @ApiOperation({
    operationId: 'listMyOffers',
    summary: "List current Provider's offers and active jobs",
  })
  @ApiOkResponse({ type: PaginatedMyOffersResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  listMyOffers(
    @CurrentUser() user: JwtPayload,
    @Query() query: ListMyOffersQueryDto,
  ): Promise<PaginatedMyOffersResponseDto> {
    return this.offersService.listMyOffers(user, query);
  }

  @ApiTags('Offers')
  @Roles('client')
  @Post('posts/:id/offers/:offerId/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'declineOffer',
    summary: 'Decline an individual pending offer while keeping post open',
  })
  @ApiOkResponse({ type: OfferResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  declineOffer(
    @Param('id', ParseUUIDPipe) postId: string,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<OfferResponseDto> {
    return this.offersService.declineOffer(postId, offerId, user);
  }

  @ApiTags('Offers')
  @Roles('client')
  @Post('posts/:id/offers/:offerId/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'acceptOffer',
    summary: 'Accept one offer, place escrow hold, and assign post',
  })
  @ApiOkResponse({ type: AcceptOfferResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  @ApiResponse({ status: 502, type: ErrorResponseDto })
  @ApiResponse({ status: 504, type: ErrorResponseDto })
  acceptOffer(
    @Param('id', ParseUUIDPipe) postId: string,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @CurrentUser() user: JwtPayload,
    @Headers('x-correlation-id') correlationId?: string,
  ): Promise<AcceptOfferResponseDto> {
    return this.offersService.acceptOffer(
      postId,
      offerId,
      user,
      correlationId?.trim() || randomUUID(),
    );
  }

  @ApiTags('Offers')
  @Roles('client')
  @Post('posts/:id/cancel-and-reopen')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'cancelAndReopenPost',
    summary:
      '2-Tier Client Cancel & Re-open (assigned -> 100% refund; on_the_way -> 50/50; in_progress -> 409)',
    description:
      'Reopens post (open), or sets status=cancelled when an expired ASAP post is cancelled without newExpiresAt.',
  })
  @ApiOkResponse({ type: CancelReopenResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  cancelAndReopenPost(
    @Param('id', ParseUUIDPipe) postId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CancelReopenDto,
  ): Promise<CancelReopenResponseDto> {
    return this.offersService.cancelAndReopenPost(postId, user, dto);
  }
}
