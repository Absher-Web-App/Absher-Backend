import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  CurrentUser,
  ErrorResponseDto,
  Roles,
  type JwtPayload,
} from '@absher/common';
import type { ModerationItemType } from '@absher/contracts';
import {
  AdminConversationListDto,
  CursorMessagesDto,
  ListMessagesQueryDto,
} from '../chat/chat.dto.js';
import { AdminService } from './admin.service.js';
import {
  AdminPostsQueryDto,
  AdminUsersQueryDto,
} from './dto/admin-query.dto.js';
import {
  AdminCategoriesResponse,
  AdminOverviewResponse,
  PaginatedAdminPostsDto,
  PaginatedAdminUsersDto,
  SuspendedUserResponseDto,
} from './dto/admin-response.dto.js';
import { SuspendUserDto } from './dto/suspend-user.dto.js';
import {
  ListModerationQueryDto,
  MODERATION_TYPES,
  ModerationItemDto,
  PaginatedModerationDto,
  UpdateModerationStatusDto,
} from './dto/moderation.dto.js';
import {
  GetVerificationDocumentQueryDto,
  ListVerificationsQueryDto,
  PaginatedProviderVerificationsDto,
  ProviderVerificationItemDto,
  ReviewVerificationDto,
} from './dto/verification.dto.js';

// Owned exclusively by BE-1 (Admin Dashboard)
@ApiTags('Admin')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Bearer token is missing or invalid' })
@ApiForbiddenResponse({ description: 'Admin role is required' })
@Roles('admin')
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('categories')
  @ApiOperation({ operationId: 'listAdminCategories' })
  @ApiOkResponse({ type: AdminCategoriesResponse })
  listCategories(): Promise<AdminCategoriesResponse> {
    return this.admin.listCategories();
  }

  @Get('overview')
  @ApiOperation({ operationId: 'getAdminOverview' })
  @ApiOkResponse({ type: AdminOverviewResponse })
  getOverview(): Promise<AdminOverviewResponse> {
    return this.admin.getOverview();
  }

  @Get('users')
  @ApiOperation({ operationId: 'listAdminUsers' })
  @ApiQuery({
    name: 'role',
    required: false,
    enum: ['all', 'client', 'provider'],
  })
  @ApiQuery({ name: 'isSuspended', required: false, type: Boolean })
  @ApiQuery({ name: 'search', required: false, type: String, maxLength: 100 })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    minimum: 1,
    default: 1,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 50,
    default: 20,
  })
  @ApiOkResponse({ type: PaginatedAdminUsersDto })
  @ApiBadRequestResponse({ description: 'Invalid users query' })
  listUsers(
    @Query() query: AdminUsersQueryDto,
  ): Promise<PaginatedAdminUsersDto> {
    return this.admin.listUsers(query);
  }

  @Get('posts')
  @ApiOperation({ operationId: 'listAdminPosts' })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: [
      'open',
      'assigned',
      'on_the_way',
      'in_progress',
      'completed',
      'cancelled',
    ],
  })
  @ApiQuery({ name: 'city', required: false, type: String, maxLength: 60 })
  @ApiQuery({
    name: 'categoryId',
    required: false,
    type: String,
    format: 'uuid',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    minimum: 1,
    default: 1,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 50,
    default: 20,
  })
  @ApiOkResponse({ type: PaginatedAdminPostsDto })
  @ApiBadRequestResponse({ description: 'Invalid posts query' })
  listPosts(
    @Query() query: AdminPostsQueryDto,
  ): Promise<PaginatedAdminPostsDto> {
    return this.admin.listPosts(query);
  }

  @Patch('users/:id/suspend')
  @ApiOperation({ operationId: 'setUserSuspension' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: SuspendedUserResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid user ID or suspension body' })
  @ApiNotFoundResponse({ description: 'Target user does not exist' })
  setUserSuspension(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: SuspendUserDto,
  ): Promise<SuspendedUserResponseDto> {
    return this.admin.setUserSuspension(id, user.sub, dto);
  }

  @Get('verifications')
  @ApiOperation({ operationId: 'listProviderVerifications' })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['all', 'pending', 'verified', 'rejected', 'unverified'],
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['oldest', 'newest'],
    default: 'oldest',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    minimum: 1,
    default: 1,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 50,
    default: 20,
  })
  @ApiOkResponse({ type: PaginatedProviderVerificationsDto })
  @ApiBadRequestResponse({ description: 'Invalid verification query' })
  listVerifications(
    @Query() query: ListVerificationsQueryDto,
  ): Promise<PaginatedProviderVerificationsDto> {
    return this.admin.listVerifications(query);
  }

  @Get('verifications/:id/document')
  @ApiOperation({ operationId: 'getProviderVerificationDocument' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiQuery({
    name: 'submissionId',
    required: false,
    type: String,
    format: 'uuid',
  })
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOkResponse({
    description: 'Private provider ID image; Cache-Control: private, no-store',
    content: {
      'image/jpeg': { schema: { type: 'string', format: 'binary' } },
      'image/png': { schema: { type: 'string', format: 'binary' } },
      'image/webp': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({ description: 'Invalid provider or submission ID' })
  @ApiNotFoundResponse({ description: 'Verification document not found' })
  @ApiConflictResponse({
    description: 'Verification document version is stale',
  })
  async getVerificationDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: GetVerificationDocumentQueryDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const { file, contentType } = await this.admin.getVerificationDocument(
      id,
      query.submissionId,
    );
    response.setHeader('Content-Type', contentType);
    response.setHeader('Cache-Control', 'private, no-store');
    return file;
  }

  @Patch('verifications/:id')
  @ApiOperation({ operationId: 'reviewProviderVerification' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ProviderVerificationItemDto })
  @ApiBadRequestResponse({
    description: 'Invalid submissionId, status, or rejection reason',
  })
  @ApiNotFoundResponse({ description: 'Provider not found' })
  @ApiConflictResponse({
    description:
      'Verification is not pending, document is missing, or submissionId is stale',
  })
  reviewVerification(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: ReviewVerificationDto,
  ): Promise<ProviderVerificationItemDto> {
    return this.admin.reviewVerification(id, dto, user.sub);
  }

  @Get('moderation')
  @ApiOperation({ operationId: 'listModerationItems' })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'Invalid moderation query, or VALIDATION_FAILED when type=all and page * limit exceeds 1000',
  })
  @ApiQuery({
    name: 'type',
    required: false,
    enum: ['all', 'admin_note', 'cancellation'],
    default: 'all',
  })
  @ApiQuery({
    name: 'adminStatus',
    required: false,
    enum: ['unread', 'reviewed', 'action_taken'],
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    minimum: 1,
    default: 1,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 50,
    default: 20,
  })
  @ApiOkResponse({ type: PaginatedModerationDto })
  listModerationItems(
    @Query() query: ListModerationQueryDto,
  ): Promise<PaginatedModerationDto> {
    return this.admin.listModerationItems(query);
  }

  @Patch('moderation/:type/:id')
  @ApiOperation({ operationId: 'updateModerationStatus' })
  @ApiParam({ name: 'type', enum: ['admin_note', 'cancellation'] })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ModerationItemDto })
  @ApiBadRequestResponse({
    description: 'Invalid moderation type, ID, or body',
  })
  @ApiNotFoundResponse({ description: 'Moderation item not found' })
  updateModerationStatus(
    @Param('type', new ParseEnumPipe(MODERATION_TYPES))
    type: ModerationItemType,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateModerationStatusDto,
  ): Promise<ModerationItemDto> {
    return this.admin.updateModerationStatus(type, id, dto);
  }

  @Get('posts/:id/conversations')
  @ApiOperation({ operationId: 'listPostConversationsForAdmin' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AdminConversationListDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  listPostConversations(
    @Param('id', ParseUUIDPipe) postId: string,
  ): Promise<AdminConversationListDto> {
    return this.admin.listPostConversations(postId);
  }

  @Get('conversations/:id/messages')
  @ApiOperation({ operationId: 'listConversationMessagesForAdmin' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: CursorMessagesDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  listConversationMessages(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ListMessagesQueryDto,
  ): Promise<CursorMessagesDto> {
    return this.admin.listConversationMessages(id, user, query);
  }
}
