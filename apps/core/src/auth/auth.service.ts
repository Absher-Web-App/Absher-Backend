import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import { DataSource } from 'typeorm';
import { jwtConfig } from '../config/jwt.config.js';
import { ProvidersService } from '../providers/providers.service.js';
import { UsersService } from '../users/users.service.js';
import { ExpiredRefreshTokenException } from './expired-refresh-token.exception.js';
import {
  type AccessTokenResponse,
  type AuthResponse,
  type LoginRequest,
  type RegisterClientRequest,
  type RegisterProviderRequest,
  UserResponse,
} from './auth.dto.js';

// Match the bcrypt work for unknown accounts.
const DUMMY_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const DAY_MS = 86_400_000;

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DataSource,
    private readonly jwt: JwtService,
    private readonly users: UsersService,
    private readonly providers: ProvidersService,
    @Inject(jwtConfig.KEY)
    private readonly config: ConfigType<typeof jwtConfig>,
  ) {}

  get refreshMaxAge(): number {
    return this.config.refreshTtlDays * DAY_MS;
  }

  registerClient(dto: RegisterClientRequest) {
    return this.register(dto, 'client');
  }

  registerProvider(dto: RegisterProviderRequest) {
    return this.register(dto, 'provider');
  }

  private async register(
    dto: RegisterProviderRequest,
    role: 'client' | 'provider',
  ) {
    const passwordHash = await hash(dto.password, 10);
    const session = this.createSession();
    return this.db.transaction(async (manager) => {
      const user = await this.users.createAccount(
        {
          fullName: dto.fullName,
          email: dto.email,
          phone: dto.phone,
          city: dto.city,
          role,
          passwordHash,
          ...session.fields,
        },
        manager,
      );
      if (role === 'provider') {
        await this.providers.createInitialProfile(
          user.id,
          dto.bio ?? null,
          manager,
        );
      }
      return this.authResponse(user, session.token);
    });
  }

  async login(dto: LoginRequest) {
    const user = await this.users.findByEmail(dto.email);
    const matches = await compare(
      dto.password,
      user?.passwordHash ?? DUMMY_HASH,
    );
    if (!user || !matches || Buffer.byteLength(dto.password, 'utf8') > 72) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const session = this.createSession();
    await this.users.updateRefreshSession(user.id, session.fields);
    return this.authResponse(user, session.token);
  }

  async refresh(
    token: string | undefined,
  ): Promise<{ body: AccessTokenResponse; token: string }> {
    const invalid = () =>
      new UnauthorizedException('Invalid or expired refresh token');
    if (!token) throw invalid();
    const refreshTokenHash = digest(token);
    const user = await this.users.findByRefreshTokenHash(refreshTokenHash);
    if (!user) throw invalid();

    const session = this.createSession();
    const rotated = await this.users.rotateRefreshSession(
      user.id,
      refreshTokenHash,
      session.fields,
    );
    if (!rotated) {
      const expired = await this.users.clearExpiredRefreshSession(
        user.id,
        refreshTokenHash,
      );
      if (expired) throw new ExpiredRefreshTokenException();
      throw invalid();
    }
    return { body: this.accessToken(user), token: session.token };
  }

  async logout(userId: string): Promise<void> {
    await this.users.updateRefreshSession(userId, {
      refreshTokenHash: null,
      refreshTokenExpiresAt: null,
    });
  }

  private createSession() {
    const token = randomBytes(32).toString('base64url');
    return {
      token,
      fields: {
        refreshTokenHash: digest(token),
        refreshTokenExpiresAt: new Date(Date.now() + this.refreshMaxAge),
      },
    };
  }

  private accessToken(
    user: Awaited<ReturnType<UsersService['getMe']>>,
  ): AccessTokenResponse {
    const accessToken = this.jwt.sign({
      sub: user.id,
      email: user.email,
      role: user.role,
    });
    const { exp, iat } = this.jwt.decode<{ exp: number; iat: number }>(
      accessToken,
    );
    return { accessToken, expiresIn: exp - iat };
  }

  private authResponse(
    user: Awaited<ReturnType<UsersService['getMe']>>,
    token: string,
  ): { body: AuthResponse; token: string } {
    return {
      body: {
        user: UserResponse.from(user),
        ...this.accessToken(user),
      },
      token,
    };
  }
}
