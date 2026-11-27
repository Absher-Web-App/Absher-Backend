import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('service_categories')
export class ServiceCategory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'name_ar', type: 'text' })
  nameAr: string;

  @Column({ name: 'name_en', type: 'text' })
  nameEn: string;

  @Column({ type: 'text', unique: true })
  slug: string;

  @Column({ name: 'icon_name', type: 'text' })
  iconName: string;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;
}
