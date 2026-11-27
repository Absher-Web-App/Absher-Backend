import { Controller } from '@nestjs/common';

// Uses root @Controller() so BE-3 mounts explicit subpaths:
// posts/:id/cancel, posts/:id/offers, offers/mine,
// posts/:id/offers/:offerId/decline, posts/:id/offers/:offerId/accept,
// posts/:id/cancel-and-reopen
@Controller()
export class OffersController {}
