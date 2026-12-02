import { getQueueToken } from '@nestjs/bullmq';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  NOTIFICATIONS_QUEUE,
  type ModerationItemResponse,
} from '@absher/contracts';
import { CategoriesService } from '../categories/categories.service.js';
import { uploadConfig } from '../config/upload.config.js';
import { OffersService } from '../offers/offers.service.js';
import { PostsService } from '../posts/posts.service.js';
import { ProvidersService } from '../providers/providers.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import { UsersService } from '../users/users.service.js';
import { AdminService } from './admin.service.js';

function item(
  id: string,
  type: 'admin_note' | 'cancellation',
  createdAt: string,
): ModerationItemResponse {
  return {
    id,
    type,
    postId: 'post-id',
    clientId: 'client-id',
    clientName: 'Client',
    providerId: 'provider-id',
    providerName: 'Provider',
    providerSuspended: false,
    postStatusAtCancel: type === 'cancellation' ? 'assigned' : null,
    rating: type === 'admin_note' ? 4 : null,
    text: 'Private moderation text',
    adminStatus: 'unread',
    adminActionLog: null,
    createdAt,
  };
}

describe('AdminService H3 (mocked OffersService and ReviewsService)', () => {
  const users = { setSuspension: vi.fn() };
  const offers = {
    listCancellationsForAdmin: vi.fn(),
    updateCancellationModeration: vi.fn(),
  };
  const reviews = {
    listAdminNotesForAdmin: vi.fn(),
    updateAdminNoteModeration: vi.fn(),
  };
  let service: AdminService;

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminService,
        { provide: CategoriesService, useValue: {} },
        { provide: UsersService, useValue: users },
        { provide: PostsService, useValue: {} },
        { provide: ProvidersService, useValue: {} },
        { provide: OffersService, useValue: offers },
        { provide: ReviewsService, useValue: reviews },
        { provide: uploadConfig.KEY, useValue: { verificationDir: 'unused' } },
        {
          provide: getQueueToken(NOTIFICATIONS_QUEUE),
          useValue: { add: vi.fn() },
        },
      ],
    }).compile();
    service = moduleRef.get(AdminService);
  });

  it('delegates an admin_note page only to ReviewsService', async () => {
    const note = item('note-1', 'admin_note', '2026-12-01T00:00:00.000Z');
    reviews.listAdminNotesForAdmin.mockResolvedValue({
      items: [note],
      total: 3,
    });
    expect(
      await service.listModerationItems({
        type: 'admin_note',
        adminStatus: 'reviewed',
        page: 2,
        limit: 1,
      }),
    ).toEqual({ data: [note], total: 3, page: 2, limit: 1 });
    expect(reviews.listAdminNotesForAdmin).toHaveBeenCalledWith({
      adminStatus: 'reviewed',
      page: 2,
      limit: 1,
    });
    expect(offers.listCancellationsForAdmin).not.toHaveBeenCalled();
  });

  it('delegates a cancellation page only to OffersService', async () => {
    const cancellation = item(
      'cancel-1',
      'cancellation',
      '2026-12-01T00:00:00.000Z',
    );
    offers.listCancellationsForAdmin.mockResolvedValue({
      items: [cancellation],
      total: 1,
    });
    expect(
      await service.listModerationItems({
        type: 'cancellation',
        page: 1,
        limit: 20,
      }),
    ).toEqual({ data: [cancellation], total: 1, page: 1, limit: 20 });
    expect(offers.listCancellationsForAdmin).toHaveBeenCalledWith({
      adminStatus: undefined,
      page: 1,
      limit: 20,
    });
    expect(reviews.listAdminNotesForAdmin).not.toHaveBeenCalled();
  });

  it('merges source prefixes before slicing a mixed second page', async () => {
    offers.listCancellationsForAdmin.mockResolvedValue({
      items: [
        item('c5', 'cancellation', '2026-12-05T00:00:00.000Z'),
        item('c3', 'cancellation', '2026-12-03T00:00:00.000Z'),
        item('c1', 'cancellation', '2026-12-01T00:00:00.000Z'),
      ],
      total: 3,
    });
    reviews.listAdminNotesForAdmin.mockResolvedValue({
      items: [
        item('n4', 'admin_note', '2026-12-04T00:00:00.000Z'),
        item('n2', 'admin_note', '2026-12-02T00:00:00.000Z'),
      ],
      total: 2,
    });
    const result = await service.listModerationItems({
      type: 'all',
      adminStatus: 'unread',
      page: 2,
      limit: 2,
    });
    expect(result.data.map((entry) => entry.id)).toEqual(['c3', 'n2']);
    expect(result).toMatchObject({ total: 5, page: 2, limit: 2 });
    expect(offers.listCancellationsForAdmin).toHaveBeenCalledWith({
      adminStatus: 'unread',
      page: 1,
      limit: 4,
    });
    expect(reviews.listAdminNotesForAdmin).toHaveBeenCalledWith({
      adminStatus: 'unread',
      page: 1,
      limit: 4,
    });
  });

  it('breaks equal-timestamp ties by ID descending', async () => {
    offers.listCancellationsForAdmin.mockResolvedValue({
      items: [item('b', 'cancellation', '2026-12-01T00:00:00.000Z')],
      total: 1,
    });
    reviews.listAdminNotesForAdmin.mockResolvedValue({
      items: [item('a', 'admin_note', '2026-12-01T00:00:00.000Z')],
      total: 1,
    });
    const result = await service.listModerationItems({
      type: 'all',
      page: 1,
      limit: 2,
    });
    expect(result.data.map((entry) => entry.id)).toEqual(['b', 'a']);
  });

  it('rejects a unified prefix above 1000 with VALIDATION_FAILED', async () => {
    await expect(
      service.listModerationItems({ type: 'all', page: 21, limit: 50 }),
    ).rejects.toMatchObject({
      response: { code: 'VALIDATION_FAILED' },
    });
    expect(offers.listCancellationsForAdmin).not.toHaveBeenCalled();
    expect(reviews.listAdminNotesForAdmin).not.toHaveBeenCalled();
  });

  it('accepts the 1000 boundary and leaves single-type deep pages uncapped', async () => {
    offers.listCancellationsForAdmin.mockResolvedValue({ items: [], total: 0 });
    reviews.listAdminNotesForAdmin.mockResolvedValue({ items: [], total: 0 });
    await service.listModerationItems({ type: 'all', page: 20, limit: 50 });
    expect(offers.listCancellationsForAdmin).toHaveBeenCalledWith({
      adminStatus: undefined,
      page: 1,
      limit: 1000,
    });
    await service.listModerationItems({
      type: 'admin_note',
      page: 21,
      limit: 50,
    });
    expect(reviews.listAdminNotesForAdmin).toHaveBeenLastCalledWith({
      adminStatus: undefined,
      page: 21,
      limit: 50,
    });
  });

  it('routes status updates by type without touching user suspension', async () => {
    const note = item('note-1', 'admin_note', '2026-12-01T00:00:00.000Z');
    const cancellation = item(
      'cancel-1',
      'cancellation',
      '2026-12-01T00:00:00.000Z',
    );
    reviews.updateAdminNoteModeration.mockResolvedValue(note);
    offers.updateCancellationModeration.mockResolvedValue(cancellation);
    expect(
      await service.updateModerationStatus('admin_note', note.id, {
        adminStatus: 'reviewed',
        adminActionLog: 'Checked note',
      }),
    ).toEqual(note);
    expect(reviews.updateAdminNoteModeration).toHaveBeenCalledWith(
      note.id,
      'reviewed',
      'Checked note',
    );
    expect(
      await service.updateModerationStatus('cancellation', cancellation.id, {
        adminStatus: 'action_taken',
      }),
    ).toEqual(cancellation);
    expect(offers.updateCancellationModeration).toHaveBeenCalledWith(
      cancellation.id,
      'action_taken',
      undefined,
    );
    expect(users.setSuspension).not.toHaveBeenCalled();
  });

  it('propagates a missing record from the owning service', async () => {
    reviews.updateAdminNoteModeration.mockRejectedValue(
      new NotFoundException('Note not found'),
    );
    await expect(
      service.updateModerationStatus('admin_note', 'missing', {
        adminStatus: 'reviewed',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
