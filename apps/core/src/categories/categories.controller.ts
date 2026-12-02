import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ErrorResponseDto, Public, Roles } from '@absher/common';
import { CategoriesService } from './categories.service.js';
import {
  CategoriesListResponse,
  CategoryResponse,
} from './dto/category-response.dto.js';
import { CreateCategoryDto } from './dto/create-category.dto.js';
import { UpdateCategoryDto } from './dto/update-category.dto.js';

@ApiTags('Categories')
@Controller('categories')
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @Public()
  @Get()
  @ApiOperation({ operationId: 'listCategories' })
  @ApiOkResponse({ type: CategoriesListResponse })
  async list(): Promise<CategoriesListResponse> {
    return { data: await this.categoriesService.listActive() };
  }

  @Roles('admin')
  @ApiBearerAuth()
  @Post()
  @ApiOperation({ operationId: 'createCategory' })
  @ApiCreatedResponse({ type: CategoryResponse })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto })
  async create(
    @Body() dto: CreateCategoryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CategoryResponse> {
    const created = await this.categoriesService.create(dto);
    res.setHeader('Location', `/v1/categories/${created.id}`);
    return created;
  }

  @Roles('admin')
  @ApiBearerAuth()
  @Patch(':id')
  @ApiOperation({ operationId: 'updateCategory' })
  @ApiOkResponse({ type: CategoryResponse })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryResponse> {
    return this.categoriesService.update(id, dto);
  }
}
