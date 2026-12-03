import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { NoNulCharacters } from '@absher/common';
import type {
  ConversationClosedReason,
  ConversationStatus,
  PostStatus,
} from '@absher/contracts';

const conversationStatuses = ['active', 'closed'] as const;

export class SendMessageDto {
  @ApiProperty({ minLength: 1, maxLength: 2000 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @NoNulCharacters()
  body: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Optional client-generated UUID for retry idempotency',
  })
  @IsOptional()
  @IsUUID()
  clientMessageId?: string;
}

export class ListConversationsQueryDto {
  @ApiPropertyOptional({ enum: conversationStatuses })
  @IsOptional()
  @IsIn(conversationStatuses)
  status?: ConversationStatus;

  @ApiPropertyOptional({ type: Number, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  page = 1;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
}

export class ListMessagesQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 30;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class ChatParticipantDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  fullName: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatarUrl: string | null;
}

export class ChatPostSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    enum: [
      'open',
      'assigned',
      'on_the_way',
      'in_progress',
      'completed',
      'cancelled',
    ],
  })
  status: PostStatus;

  @ApiProperty()
  categoryNameAr: string;

  @ApiProperty()
  categoryNameEn: string;
}

export class ConversationSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  offerId: string;

  @ApiProperty({ format: 'uuid' })
  postId: string;

  @ApiProperty({ format: 'uuid' })
  clientId: string;

  @ApiProperty({ format: 'uuid' })
  providerId: string;

  @ApiProperty({ enum: conversationStatuses })
  status: ConversationStatus;

  @ApiPropertyOptional({
    enum: ['completed', 'cancelled'],
    nullable: true,
  })
  closedReason: ConversationClosedReason | null;

  @ApiProperty({ type: ChatParticipantDto })
  counterparty: ChatParticipantDto;

  @ApiProperty({ type: ChatPostSummaryDto })
  post: ChatPostSummaryDto;

  @ApiPropertyOptional({ type: String, nullable: true })
  lastMessagePreview: string | null;

  @ApiProperty({ format: 'date-time' })
  lastActivityAt: string;

  @ApiProperty({ type: Number })
  unreadCount: number;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  clientLastReadAt: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  providerLastReadAt: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  closedAt: string | null;
}

export class PaginatedConversationsDto {
  @ApiProperty({ type: [ConversationSummaryDto] })
  data: ConversationSummaryDto[];

  @ApiProperty({ type: Number })
  total: number;

  @ApiProperty({ type: Number })
  page: number;

  @ApiProperty({ type: Number })
  limit: number;
}

export class MessageResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  conversationId: string;

  @ApiProperty({ format: 'uuid' })
  senderId: string;

  @ApiProperty()
  body: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  clientMessageId: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class CursorMessagesDto {
  @ApiProperty({ type: [MessageResponseDto] })
  data: MessageResponseDto[];

  @ApiPropertyOptional({ type: String, nullable: true })
  nextCursor: string | null;

  @ApiProperty()
  hasMore: boolean;
}

export class MarkReadResponseDto {
  @ApiProperty({ format: 'uuid' })
  conversationId: string;

  @ApiProperty({ format: 'date-time' })
  readAt: string;
}

export class AdminConversationListDto {
  @ApiProperty({ type: [ConversationSummaryDto] })
  data: ConversationSummaryDto[];
}
