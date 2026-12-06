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
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { CookieOptions, Request, Response } from 'express';
import {
  CurrentUser,
  ErrorResponseDto,
  Public,
  ThrottleFailClosed,
  type JwtPayload,
} from '@absher/common';
import { AuthThrottle } from './auth-throttle.decorator.js';
import {
  AccessTokenResponse,
  AuthResponse,
  ForgotPasswordRequest,
  LoginRequest,
  RegisterClientRequest,
  RegisterProviderRequest,
  RegistrationOtpResponse,
  ResendRegistrationCodeRequest,
  ResetPasswordRequest,
  VerifyRegistrationRequest,
  VerifyResetCodeRequest,
  VerifyResetCodeResponse,
} from './auth.dto.js';
import { AuthService } from './auth.service.js';
import { ExpiredRefreshTokenException } from './expired-refresh-token.exception.js';

const REFRESH_COOKIE = 'absher_refresh_token';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(jwtConfig.KEY)
    private readonly config: ConfigType<typeof jwtConfig>,
  ) {}

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('register')
  @Post('register/client')
  @HttpCode(202)
  @ApiOperation({ operationId: 'registerClient' })
  @ApiAcceptedResponse({ type: RegistrationOtpResponse })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async registerClient(
    @Body() dto: RegisterClientRequest,
  ): Promise<RegistrationOtpResponse> {
    return this.auth.registerClient(dto);
  }

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('register')
  @Post('register/provider')
  @HttpCode(202)
  @ApiOperation({ operationId: 'registerProvider' })
  @ApiAcceptedResponse({ type: RegistrationOtpResponse })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async registerProvider(
    @Body() dto: RegisterProviderRequest,
  ): Promise<RegistrationOtpResponse> {
    return this.auth.registerProvider(dto);
  }

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('registerVerify')
  @Post('register/verify')
  @HttpCode(201)
  @ApiOperation({ operationId: 'verifyRegistration' })
  @ApiCreatedResponse({ type: AuthResponse })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async verifyRegistration(
    @Body() dto: VerifyRegistrationRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    return this.sendSession(response, await this.auth.verifyRegistration(dto));
  }

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('registerResend')
  @Post('register/resend')
  @HttpCode(202)
  @ApiOperation({ operationId: 'resendRegistrationCode' })
  @ApiAcceptedResponse({ type: RegistrationOtpResponse })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async resendRegistrationCode(
    @Body() dto: ResendRegistrationCodeRequest,
  ): Promise<RegistrationOtpResponse> {
    return this.auth.resendRegistrationCode(dto);
  }

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('login')
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ operationId: 'login' })
  @ApiOkResponse({ type: AuthResponse })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async login(
    @Body() dto: LoginRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponse> {
    return this.sendSession(response, await this.auth.login(dto, request.ip));
  }

  @Public()
  @AuthThrottle('refresh')
  @Post('refresh')
  @HttpCode(200)
  @ApiCookieAuth('RefreshCookieAuth')
  @ApiOperation({ operationId: 'refreshToken' })
  @ApiOkResponse({ type: AccessTokenResponse })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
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
  @ThrottleFailClosed()
  @AuthThrottle('passwordForgot')
  @Post('password/forgot')
  @HttpCode(204)
  @ApiOperation({ operationId: 'forgotPassword' })
  @ApiNoContentResponse()
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async forgotPassword(@Body() dto: ForgotPasswordRequest): Promise<void> {
    await this.auth.forgotPassword(dto);
  }

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('passwordVerify')
  @Post('password/verify')
  @HttpCode(200)
  @ApiOperation({ operationId: 'verifyResetCode' })
  @ApiOkResponse({ type: VerifyResetCodeResponse })
  @ApiResponse({ status: 429, type: ErrorResponseDto })
  async verifyResetCode(
    @Body() dto: VerifyResetCodeRequest,
  ): Promise<VerifyResetCodeResponse> {
    return this.auth.verifyResetCode(dto);
  }

  @Public()
  @ThrottleFailClosed()
  @AuthThrottle('passwordReset')
  @Post('password/reset')
  @HttpCode(204)
  @ApiOperation({ operationId: 'resetPassword' })
  @ApiNoContentResponse()
  @ApiResponse({ status: 429, type: ErrorResponseDto })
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
