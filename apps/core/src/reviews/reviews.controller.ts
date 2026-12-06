import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  ErrorResponseDto,
  type JwtPayload,
  Roles,
} from '@absher/common';
import {
  CompletePostDto,
  CompletePostResponseDto,
} from './dto/complete-post.dto.js';
import { ReviewsService } from './reviews.service.js';

// Uses root @Controller() so BE-3 mounts explicit subpath: posts/:id/complete
@ApiTags('Reviews')
@ApiBearerAuth()
@Controller()
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Roles('client')
  @Post('posts/:id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    operationId: 'completePost',
    summary:
      'Complete in-progress job, submit 1-5 star public rating + optional Admin-only private note, and queue payment release',
  })
  @ApiOkResponse({ type: CompletePostResponseDto })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  completePost(
    @Param('id', ParseUUIDPipe) postId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CompletePostDto,
  ): Promise<CompletePostResponseDto> {
    return this.reviewsService.completePost(postId, user, dto);
  }
}
