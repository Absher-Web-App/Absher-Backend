import { Injectable } from '@nestjs/common';

@Injectable()
export class NotificationsService {
  getStatus(): { status: 'ok'; service: 'notifications' } {
    return { status: 'ok', service: 'notifications' };
  }
}
