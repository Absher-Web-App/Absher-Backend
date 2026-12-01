import { Test, type TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { AdminNote } from './entities/admin-note.entity.js';
import { Review } from './entities/review.entity.js';
import { ReviewsService } from './reviews.service.js';

describe('ReviewsService frozen moderation helpers', () => {
  let module: TestingModule;
  let service: ReviewsService;
  let notes: {
    findAndCount: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    findOne: ReturnType<typeof vi.fn>;
    countBy: ReturnType<typeof vi.fn>;
  };
  let query: {
    where: ReturnType<typeof vi.fn>;
    getMany: ReturnType<typeof vi.fn>;
  };
  beforeEach(async () => {
    vi.clearAllMocks();
    const note = {
      id: 'note',
      postId: 'post',
      clientId: 'client',
      providerId: 'provider',
      client: { fullName: 'Client' },
      provider: { fullName: 'Provider', isSuspended: false },
      noteText: 'Private note',
      adminStatus: 'unread',
      adminActionLog: null,
      createdAt: new Date(0),
    };
    notes = {
      findAndCount: vi.fn().mockResolvedValue([[note], 1]),
      update: vi.fn().mockResolvedValue({ affected: 1 }),
      findOne: vi.fn().mockResolvedValue(note),
      countBy: vi.fn().mockResolvedValue(3),
    };
    query = {
      where: vi.fn().mockReturnThis(),
      getMany: vi.fn().mockResolvedValue([{ postId: 'post', rating: 4 }]),
    };
    module = await Test.createTestingModule({
      providers: [
        ReviewsService,
        { provide: getRepositoryToken(AdminNote), useValue: notes },
        {
          provide: getRepositoryToken(Review),
          useValue: { createQueryBuilder: () => query },
        },
      ],
    }).compile();
    service = module.get(ReviewsService);
  });
  afterEach(async () => module.close());
  it('maps notes with ratings using one batched query', async () => {
    const result = await service.listAdminNotesForAdmin({ page: 1, limit: 10 });
    expect(result).toMatchObject({
      total: 1,
      items: [
        {
          type: 'admin_note',
          text: 'Private note',
          rating: 4,
          postStatusAtCancel: null,
        },
      ],
    });
    expect(query.getMany).toHaveBeenCalledOnce();
    expect(result.items[0]).not.toHaveProperty('provider');
  });
  it('does not query reviews for an empty page', async () => {
    notes.findAndCount.mockResolvedValue([[], 0]);
    await expect(
      service.listAdminNotesForAdmin({ page: 1, limit: 10 }),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(query.getMany).not.toHaveBeenCalled();
  });
  it('updates review status and action log', async () => {
    await service.updateAdminNoteModeration(
      'note',
      'action_taken',
      'Suspended',
    );
    expect(notes.update).toHaveBeenCalledWith('note', {
      adminStatus: 'action_taken',
      adminActionLog: 'Suspended',
    });
  });
  it('returns 404 for a missing note', async () => {
    notes.update.mockResolvedValue({ affected: 0 });
    await expect(
      service.updateAdminNoteModeration('missing', 'reviewed'),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('counts unread notes only', async () => {
    await expect(service.countUnreadAdminNotes()).resolves.toBe(3);
    expect(notes.countBy).toHaveBeenCalledWith({ adminStatus: 'unread' });
  });
});
