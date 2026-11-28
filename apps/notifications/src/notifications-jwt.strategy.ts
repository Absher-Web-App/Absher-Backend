import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { JwtPayload } from '@absher/common';
import { notificationsConfig } from './notifications.config.js';

@Injectable()
export class NotificationsJwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @Inject(notificationsConfig.KEY)
    config: ConfigType<typeof notificationsConfig>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.jwtSecret,
      algorithms: ['HS256'],
    });
  }

  validate({ sub, email, role }: JwtPayload): JwtPayload {
    return { sub, email, role };
  }
}
