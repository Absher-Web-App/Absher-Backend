import { ApiProperty } from '@nestjs/swagger';

export class CategoryResponse {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  nameAr: string;

  @ApiProperty()
  nameEn: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  iconName: string;

  @ApiProperty()
  isActive: boolean;
}

export class CategoriesListResponse {
  @ApiProperty({ type: [CategoryResponse] })
  data: CategoryResponse[];
}
