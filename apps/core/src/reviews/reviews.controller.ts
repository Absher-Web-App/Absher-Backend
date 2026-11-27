import { Controller } from '@nestjs/common';

// Uses root @Controller() so BE-3 mounts explicit subpath: posts/:id/complete
@Controller()
export class ReviewsController {}
