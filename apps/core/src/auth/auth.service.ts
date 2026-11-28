import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import { DataSource } from 'typeorm';
import { jwtConfig } from '../config/jwt.config.js';
import { ProviderProfile } from '../providers/entities/provider-profile.entity.js';
import { User } from '../users/entities/user.entity.js';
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
      const user = await manager.save(
        manager.create(User, {
          fullName: dto.fullName,
          email: dto.email,
          phone: dto.phone,
          city: dto.city,
          role,
          passwordHash,
          ...session.fields,
        }),
      );
      if (role === 'provider') {
        await manager.insert(ProviderProfile, {
          userId: user.id,
          bio: dto.bio ?? null,
          verificationStatus: 'unverified',
        });
      }
      return this.authResponse(user, session.token);
    });
  }

  async login(dto: LoginRequest) {
    const users = this.db.getRepository(User);
    const user = await users.findOneBy({ email: dto.email });
    const matches = await compare(
      dto.password,
      user?.passwordHash ?? DUMMY_HASH,
    );
    if (!user || !matches || Buffer.byteLength(dto.password, 'utf8') > 72) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const session = this.createSession();
    await users.update(user.id, session.fields);
    return this.authResponse(user, session.token);
  }

  async refresh(
    token: string | undefined,
  ): Promise<{ body: AccessTokenResponse; token: string }> {
    const invalid = () =>
      new UnauthorizedException('Invalid or expired refresh token');
    if (!token) throw invalid();
    const users = this.db.getRepository(User);
    const refreshTokenHash = digest(token);
    const user = await users.findOneBy({ refreshTokenHash });
    if (!user) throw invalid();

    const session = this.createSession();
    const updated = await users
      .createQueryBuilder()
      .update()
      .set(session.fields)
      .where({ id: user.id, refreshTokenHash })
      .andWhere('refresh_token_expires_at > NOW()')
      .execute();
    if (!updated.affected) {
      // Match the old hash so a concurrent rotation cannot be revoked here.
      await users
        .createQueryBuilder()
        .update()
        .set({ refreshTokenHash: null, refreshTokenExpiresAt: null })
        .where({ id: user.id, refreshTokenHash })
        .andWhere(
          '(refresh_token_expires_at IS NULL OR refresh_token_expires_at <= NOW())',
        )
        .execute();
      throw invalid();
    }
    return { body: this.accessToken(user), token: session.token };
  }

  async logout(userId: string): Promise<void> {
    await this.db
      .getRepository(User)
      .update(userId, { refreshTokenHash: null, refreshTokenExpiresAt: null });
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

  private accessToken(user: User): AccessTokenResponse {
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
    user: User,
    token: string,
  ): { body: AuthResponse; token: string } {
    return {
      body: { user: UserResponse.from(user), ...this.accessToken(user) },
      token,
    };
  }
}
