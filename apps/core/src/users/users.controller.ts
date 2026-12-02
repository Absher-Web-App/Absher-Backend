import { Body, Controller, Get, Patch } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type JwtPayload } from '@absher/common';
import { UserResponse } from '../auth/auth.dto.js';
import { UpdateUserRequest } from './update-user.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('Users & Providers')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ApiOperation({ operationId: 'getMe' })
  @ApiOkResponse({ type: UserResponse })
  async getMe(@CurrentUser() user: JwtPayload): Promise<UserResponse> {
    return UserResponse.from(await this.users.getMe(user.sub));
  }

  @Patch('me')
  @ApiOperation({ operationId: 'updateMe' })
  @ApiOkResponse({ type: UserResponse })
  async updateMe(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateUserRequest,
  ): Promise<UserResponse> {
    return UserResponse.from(await this.users.updateMe(user.sub, dto));
  }
}
