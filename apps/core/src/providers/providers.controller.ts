import type { VerificationImage } from './verification-image.js';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  HttpCode,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_VERIFICATION_FILE_BYTES } from '../config/upload.config.js';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles, type JwtPayload } from '@absher/common';
import {
  MyProviderProfileResponse,
  ProviderPublicProfileResponse,
  UpdateProviderRequest,
} from './provider-profile.dto.js';
import { ProvidersService } from './providers.service.js';

@ApiTags('Users & Providers')
@ApiBearerAuth()
@Controller('providers')
export class ProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @Roles('provider')
  @Get('me')
  @ApiOperation({ operationId: 'getMyProviderProfile' })
  @ApiOkResponse({ type: MyProviderProfileResponse })
  async getMe(
    @CurrentUser() user: JwtPayload,
  ): Promise<MyProviderProfileResponse> {
    return MyProviderProfileResponse.from(
      await this.providers.getProfile(user.sub),
    );
  }

  @Roles('provider')
  @Patch('me')
  @ApiOperation({ operationId: 'updateMyProviderProfile' })
  @ApiOkResponse({ type: MyProviderProfileResponse })
  async updateMe(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateProviderRequest,
  ): Promise<MyProviderProfileResponse> {
    return MyProviderProfileResponse.from(
      await this.providers.updateBio(user.sub, dto.bio),
    );
  }

  @Roles('provider')
  @Post('me/verification')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_VERIFICATION_FILE_BYTES + 1, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({ operationId: 'submitProviderVerification' })
  @ApiOkResponse({ type: MyProviderProfileResponse })
  async submitVerification(
    @CurrentUser() user: JwtPayload,
    @UploadedFile() file?: VerificationImage,
  ): Promise<MyProviderProfileResponse> {
    return MyProviderProfileResponse.from(
      await this.providers.submitVerification(user.sub, file),
    );
  }

  @Get(':id')
  @ApiOperation({ operationId: 'getProviderProfile' })
  @ApiOkResponse({ type: ProviderPublicProfileResponse })
  async getProfile(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ProviderPublicProfileResponse> {
    return ProviderPublicProfileResponse.from(
      await this.providers.getProfile(id),
    );
  }
}
