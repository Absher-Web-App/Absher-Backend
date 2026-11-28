import {
  Controller,
  Body,
  Get,
  HttpCode,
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
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Roles, type JwtPayload } from '@absher/common';
import {
  CreatePostRequest,
  FilterPostsQueryDto,
  MyPostsQueryDto,
} from './post-requests.dto.js';
import { PaginatedPostsResponse, PostResponse } from './post-responses.dto.js';
import { PostsService } from './posts.service.js';

@ApiTags('Posts')
@ApiBearerAuth()
@Controller('posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  @Roles('client')
  @Post()
  @ApiOperation({ operationId: 'createPost' })
  @ApiCreatedResponse({ type: PostResponse })
  async create(
    @CurrentUser() viewer: JwtPayload,
    @Body() dto: CreatePostRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const post = await this.posts.create(viewer, dto);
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
