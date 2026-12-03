import {
  Controller,
  Body,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { jwtConfig } from '../config/jwt.config.js';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import { CurrentUser, Public, type JwtPayload } from '@absher/common';
import {
  AccessTokenResponse,
  AuthResponse,
  ForgotPasswordRequest,
  LoginRequest,
  RegisterClientRequest,
  RegisterProviderRequest,
  ResetPasswordRequest,
  VerifyResetCodeRequest,
  VerifyResetCodeResponse,
} from './auth.dto.js';
import { AuthService } from './auth.service.js';
import { ExpiredRefreshTokenException } from './expired-refresh-token.exception.js';

const REFRESH_COOKIE = 'absher_refresh_token';

@ApiTags('Auth')
@Throttle({ default: { limit: 5, ttl: 60_000 } })
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(jwtConfig.KEY)
    private readonly config: ConfigType<typeof jwtConfig>,
  ) {}

  @Public()
  @Post('register/client')
  @ApiOperation({ operationId: 'registerClient' })
  @ApiCreatedResponse({ type: AuthResponse })
  async registerClient(
    @Body() dto: RegisterClientRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    return this.sendSession(response, await this.auth.registerClient(dto));
  }

  @Public()
  @Post('register/provider')
  @ApiOperation({ operationId: 'registerProvider' })
  @ApiCreatedResponse({ type: AuthResponse })
  async registerProvider(
    @Body() dto: RegisterProviderRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    return this.sendSession(response, await this.auth.registerProvider(dto));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ operationId: 'login' })
  @ApiOkResponse({ type: AuthResponse })
  async login(
    @Body() dto: LoginRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    return this.sendSession(response, await this.auth.login(dto));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth('RefreshCookieAuth')
  @ApiOperation({ operationId: 'refreshToken' })
  @ApiOkResponse({ type: AccessTokenResponse })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AccessTokenResponse> {
    const token: unknown = request.cookies?.[REFRESH_COOKIE];
    try {
      return this.sendSession(
        response,
        await this.auth.refresh(typeof token === 'string' ? token : undefined),
      );
    } catch (error) {
      // A replay or lost rotation may arrive after another tab set a valid cookie.
      // Only clear when the presented hash was actually removed as expired.
      if (error instanceof ExpiredRefreshTokenException)
        response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      throw error;
    }
  }

  @SkipThrottle()
  @Post('logout')
  @HttpCode(204)
  @ApiBearerAuth()
  @ApiOperation({ operationId: 'logout' })
  @ApiNoContentResponse()
  async logout(
    @CurrentUser() user: JwtPayload,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.auth.logout(user.sub);
    response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(204)
  @ApiOperation({ operationId: 'forgotPassword' })
  @ApiNoContentResponse()
  async forgotPassword(@Body() dto: ForgotPasswordRequest): Promise<void> {
    await this.auth.forgotPassword(dto);
  }

  @Public()
  @Post('password/verify')
  @HttpCode(200)
  @ApiOperation({ operationId: 'verifyResetCode' })
  @ApiOkResponse({ type: VerifyResetCodeResponse })
  async verifyResetCode(
    @Body() dto: VerifyResetCodeRequest,
  ): Promise<VerifyResetCodeResponse> {
    return this.auth.verifyResetCode(dto);
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  @ApiOperation({ operationId: 'resetPassword' })
  @ApiNoContentResponse()
  async resetPassword(@Body() dto: ResetPasswordRequest): Promise<void> {
    await this.auth.resetPassword(dto);
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: '/v1/auth',
    };
  }

  private sendSession<T>(
    response: Response,
    session: { body: T; token: string },
  ): T {
    response.cookie(REFRESH_COOKIE, session.token, {
      ...this.cookieOptions(),
      maxAge: this.auth.refreshMaxAge,
    });
    return session.body;
  }
}
