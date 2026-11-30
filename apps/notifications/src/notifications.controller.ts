import { Controller, Get } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '@absher/common';
import { NotificationsService } from './notifications.service.js';

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Public()
  @SkipThrottle()
  @Get('health/live')
  getHealthLive(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get()
  getStatus(): { status: 'ok'; service: 'notifications' } {
    return this.notificationsService.getStatus();
  }
}
