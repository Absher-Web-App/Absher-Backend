import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Body,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Roles } from '@absher/common';
import { uploadConfig } from '../config/upload.config.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewVerificationRequest } from './review-verification.dto.js';

@ApiTags('Admin')
@ApiBearerAuth()
@Roles('admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly providers: ProvidersService,
    @Inject(uploadConfig.KEY)
    private readonly upload: ConfigType<typeof uploadConfig>,
  ) {}

  @Get('verifications/:id/document')
  @ApiOperation({ operationId: 'getProviderVerificationDocument' })
  async document(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { key, version } = await this.providers.getVerificationDocument(id);
    if (
      basename(key) !== key ||
      !/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(key)
    ) {
      throw new NotFoundException('Verification document not found');
    }
    let handle;
    try {
      handle = await open(join(this.upload.verificationDir, key), 'r');
    } catch {
      throw new NotFoundException('Verification document not found');
    }
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Document-Version', version);
    const ext = key.split('.').at(-1);
    return new StreamableFile(handle.createReadStream(), {
      type:
        ext === 'png'
          ? 'image/png'
          : ext === 'webp'
            ? 'image/webp'
            : 'image/jpeg',
    });
  }

  @Patch('verifications/:id')
  @ApiOperation({ operationId: 'reviewProviderVerification' })
  review(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewVerificationRequest,
  ) {
    return this.providers.reviewVerification(
      id,
      dto.status,
      dto.documentVersion,
      dto.reason,
    );
  }
}
