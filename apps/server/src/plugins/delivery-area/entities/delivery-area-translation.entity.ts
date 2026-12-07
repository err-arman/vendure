import { LanguageCode } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { VendureEntity } from '@vendure/core';
import { Column, Entity, Index, ManyToOne } from 'typeorm';
import { DeliveryArea } from './delivery-area.entity';

@Entity()
export class DeliveryAreaTranslation extends VendureEntity {
  constructor(input?: DeepPartial<DeliveryAreaTranslation>) {
    super(input);
  }

  @Column('varchar')
  languageCode: LanguageCode;

  @Column({ default: '' })
  name: string;

  @Column({ default: '' })
  description: string;

  @Index()
  @ManyToOne(() => DeliveryArea, base => base.translations, { onDelete: 'CASCADE' })
  base: DeliveryArea;
}
