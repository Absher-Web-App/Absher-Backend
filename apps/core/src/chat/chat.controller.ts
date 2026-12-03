import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  ErrorResponseDto,
  type JwtPayload,
  Roles,
} from '@absher/common';
import {
  ConversationSummaryDto,
  CursorMessagesDto,
  ListConversationsQueryDto,
  ListMessagesQueryDto,
  MarkReadResponseDto,
  MessageResponseDto,
  PaginatedConversationsDto,
  SendMessageDto,
} from './chat.dto.js';
import { ChatService } from './chat.service.js';

@ApiTags('Chat')
@ApiBearerAuth()
@Roles('client', 'provider')
@Controller('conversations')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get()
  @ApiOperation({
    operationId: 'listMyConversations',
    summary: 'List conversations for the authenticated client or provider',
  })
  @ApiOkResponse({ type: PaginatedConversationsDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  listMyConversations(
    @CurrentUser() user: JwtPayload,
    @Query() query: ListConversationsQueryDto,
  ): Promise<PaginatedConversationsDto> {
    return this.chatService.listMyConversations(user, query);
  }

  @Get('by-post/:postId')
  @ApiOperation({
    operationId: 'getConversationByPost',
    summary: 'Get the caller conversation for a specific post',
  })
  @ApiParam({ name: 'postId', format: 'uuid' })
  @ApiOkResponse({ type: ConversationSummaryDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  getConversationByPost(
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<ConversationSummaryDto> {
    return this.chatService.getConversationByPost(postId, user);
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'getConversation',
    summary: 'Get details for a conversation the caller participates in',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ConversationSummaryDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  getConversation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<ConversationSummaryDto> {
    return this.chatService.getConversation(id, user);
  }

  @Get(':id/messages')
  @ApiOperation({
    operationId: 'listConversationMessages',
    summary: 'List cursor-paginated messages in a conversation (newest first)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: CursorMessagesDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  listMessages(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ListMessagesQueryDto,
  ): Promise<CursorMessagesDto> {
    return this.chatService.listMessages(id, user, query);
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    operationId: 'sendChatMessage',
    summary: 'Send a text message in an active conversation',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: MessageResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  sendMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: SendMessageDto,
  ): Promise<MessageResponseDto> {
    return this.chatService.sendMessage(id, user, dto);
  }

  @Patch(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'markConversationRead',
    summary: 'Mark messages in a conversation as read up to now',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: MarkReadResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  markAsRead(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<MarkReadResponseDto> {
    return this.chatService.markAsRead(id, user);
  }
}
