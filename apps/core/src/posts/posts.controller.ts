import {
  BadRequestException,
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
  ApiHeader,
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
import {
  CreatePostRequest,
  FilterPostsQueryDto,
  MyPostsQueryDto,
} from './post-requests.dto.js';
import { PaginatedPostsResponse, PostResponse } from './post-responses.dto.js';
import { PostsService } from './posts.service.js';

const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseOptionalIdempotencyKey(
  rawHeader: string | string[] | undefined,
): string | undefined {
  if (rawHeader === undefined) {
    return undefined;
  }
  if (Array.isArray(rawHeader)) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: 'Idempotency-Key header must be a single value',
      details: [
        {
          field: 'Idempotency-Key',
          message: 'Idempotency-Key header must not be repeated',
        },
      ],
    });
  }
  const trimmed = rawHeader.trim();
  const message = !trimmed
    ? 'Idempotency-Key header must be a non-empty string'
    : trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH
      ? 'Idempotency-Key header must be at most 255 characters'
      : hasControlCharacters(trimmed)
        ? 'Idempotency-Key header must not contain control characters'
        : null;
  if (message) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message,
      details: [{ field: 'Idempotency-Key', message }],
    });
  }
  return trimmed;
}

@ApiTags('Posts')
@ApiBearerAuth()
@Controller('posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  @Roles('client')
  @Post()
  @ApiOperation({ operationId: 'createPost' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Optional client-generated key scoped to the client for idempotent post publication retries.',
    schema: { type: 'string', minLength: 1, maxLength: 255 },
  })
  @ApiCreatedResponse({ type: PostResponse })
  @ApiOkResponse({
    type: PostResponse,
    description: 'Existing post returned via Idempotency-Key replay',
  })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  async create(
    @CurrentUser() viewer: JwtPayload,
    @Body() dto: CreatePostRequest,
    @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const parsedKey = parseOptionalIdempotencyKey(idempotencyKey);
    const { post, created } = await this.posts.create(viewer, dto, parsedKey);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    res.location(`/v1/posts/${post.id}`);
    return post;
  }

  @Roles('provider')
  @Get()
  @ApiOperation({ operationId: 'listOpenPosts' })
  @ApiOkResponse({ type: PaginatedPostsResponse })
  list(@CurrentUser() viewer: JwtPayload, @Query() query: FilterPostsQueryDto) {
    return this.posts.listOpen(viewer, query);
  }

  @Roles('client')
  @Get('mine')
  @ApiOperation({ operationId: 'listMyPosts' })
  @ApiOkResponse({ type: PaginatedPostsResponse })
  mine(@CurrentUser() viewer: JwtPayload, @Query() query: MyPostsQueryDto) {
    return this.posts.listMine(viewer, query);
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getPostById' })
  @ApiOkResponse({ type: PostResponse })
  detail(
    @CurrentUser() viewer: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.posts.detail(id, viewer);
  }

  @Roles('provider')
  @Post(':id/depart')
  @HttpCode(200)
  @ApiOperation({ operationId: 'departForPost' })
  @ApiOkResponse({ type: PostResponse })
  depart(
    @CurrentUser() viewer: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.posts.advance(id, viewer, 'depart');
  }

  @Roles('provider')
  @Post(':id/start')
  @HttpCode(200)
  @ApiOperation({ operationId: 'startPostWork' })
  @ApiOkResponse({ type: PostResponse })
  start(
    @CurrentUser() viewer: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.posts.advance(id, viewer, 'start');
  }
}
