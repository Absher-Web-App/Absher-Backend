import type { INestApplication } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import { jwtConfig } from '../config/jwt.config.js';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from '@absher/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { ExpiredRefreshTokenException } from './expired-refresh-token.exception.js';

describe('AuthController refresh cookie ordering', () => {
  let app: INestApplication;
  let refresh: ReturnType<typeof vi.fn>;
  let forgotPassword: ReturnType<typeof vi.fn>;
  let verifyResetCode: ReturnType<typeof vi.fn>;
  let resetPassword: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    refresh = vi.fn();
    forgotPassword = vi.fn().mockResolvedValue(undefined);
    verifyResetCode = vi
      .fn()
      .mockResolvedValue({ resetToken: 'reset-tok-1234567890' });
    resetPassword = vi.fn().mockResolvedValue(undefined);
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        {
          provide: AuthService,
          useValue: {
            refresh,
            refreshMaxAge: 60_000,
            forgotPassword,
            verifyResetCode,
            resetPassword,
          },
        },
        { provide: jwtConfig.KEY, useValue: { isProduction: false } },
      ],
    }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
  });

  afterEach(async () => app.close());

  it('does not erase the winning cookie when a losing refresh responds last', async () => {
    let failLoser!: (error: Error) => void;
    refresh
      .mockResolvedValueOnce({
        body: { accessToken: 'access', expiresIn: 900 },
        token: 'replacement',
      })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failLoser = reject;
          }),
      );
    const http = request(app.getHttpServer());
    const winner = await http
      .post('/v1/auth/refresh')
      .set('Cookie', 'absher_refresh_token=old')
      .expect(200);
    expect(winner.headers['set-cookie'][0]).toContain(
      'absher_refresh_token=replacement;',
    );
    const lateResponse = http
      .post('/v1/auth/refresh')
      .set('Cookie', 'absher_refresh_token=old')
      .then((response) => response);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    failLoser(new UnauthorizedException('Invalid or expired refresh token'));
    const loser = await lateResponse;
    expect(loser.status).toBe(401);
    expect(loser.headers['set-cookie']).toBeUndefined();
  });

  it('still clears the cookie when the database confirmed expiry cleanup', async () => {
    refresh.mockRejectedValue(new ExpiredRefreshTokenException());
    const response = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .set('Cookie', 'absher_refresh_token=expired')
      .expect(401);
    expect(response.headers['set-cookie'][0]).toContain(
      'absher_refresh_token=;',
    );
    expect(response.headers['set-cookie'][0]).toContain('Path=/v1/auth');
  });

  it('does not mutate cookies for an unknown, revoked, or missing token', async () => {
    refresh.mockRejectedValue(
      new UnauthorizedException('Invalid or expired refresh token'),
    );
    const response = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .expect(401);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('normalizes email and validates DTOs on password reset routes', async () => {
    await request(app.getHttpServer())
      .post('/v1/auth/password/forgot')
      .send({ email: '  User@Example.COM  ' })
      .expect(204);
    expect(forgotPassword).toHaveBeenCalledWith({
      email: 'user@example.com',
    });

    await request(app.getHttpServer())
      .post('/v1/auth/password/verify')
      .send({ email: 'User@Example.COM', code: '12345' })
      .expect(400);

    const verifyRes = await request(app.getHttpServer())
      .post('/v1/auth/password/verify')
      .send({ email: 'User@Example.COM', code: '123456' })
      .expect(200);
    expect(verifyRes.body).toEqual({ resetToken: 'reset-tok-1234567890' });

    await request(app.getHttpServer())
      .post('/v1/auth/password/reset')
      .send({ resetToken: 'reset-tok-1234567890', password: 'NewPassword123!' })
      .expect(204);
    expect(resetPassword).toHaveBeenCalledWith({
      resetToken: 'reset-tok-1234567890',
      password: 'NewPassword123!',
    });
  });
});
