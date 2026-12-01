import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CategoriesService } from './categories.service.js';
import { ServiceCategory } from './entities/service-category.entity.js';

describe('CategoriesService', () => {
  let service: CategoriesService;
  const mockRepo = {
    findOne: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        CategoriesService,
        {
          provide: getRepositoryToken(ServiceCategory),
          useValue: mockRepo,
        },
      ],
    }).compile();

    service = moduleRef.get(CategoriesService);
  });

  it('returns active category matching id and isActive=true', async () => {
    const category: ServiceCategory = {
      id: '11111111-1111-4111-8111-111111111101',
      nameAr: 'غسيل سيارة',
      nameEn: 'Car Wash',
      slug: 'car-wash',
      iconName: 'car',
      isActive: true,
    };
    mockRepo.findOne.mockResolvedValue(category);

    const result = await service.findActiveById(category.id);

    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: { id: category.id, isActive: true },
    });
    expect(result).toEqual(category);
  });

  it('returns null when category is inactive or missing', async () => {
    mockRepo.findOne.mockResolvedValue(null);

    const result = await service.findActiveById(
      '11111111-1111-4111-8111-111111111999',
    );

    expect(mockRepo.findOne).toHaveBeenCalledWith({
      where: {
        id: '11111111-1111-4111-8111-111111111999',
        isActive: true,
      },
    });
    expect(result).toBeNull();
  });
});
