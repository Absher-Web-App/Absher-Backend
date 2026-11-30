import { Test, type TestingModule } from '@nestjs/testing';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

describe('NotificationsController', () => {
  let notificationsController: NotificationsController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [NotificationsService],
    }).compile();

    notificationsController = app.get<NotificationsController>(
      NotificationsController,
    );
  });

  it('returns { status: "ok" } on liveness probe', () => {
    expect(notificationsController.getHealthLive()).toEqual({ status: 'ok' });
  });

  it('returns service status on root notifications route', () => {
    expect(notificationsController.getStatus()).toEqual({
      status: 'ok',
      service: 'notifications',
    });
  });
});
