import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DeepPartial } from '@vendure/common/lib/shared-types';
import { Money, VendureEntity } from '@vendure/core';
import { Column, Entity, Index, ManyToOne, Unique } from 'typeorm';
import { DeliveryArea } from './delivery-area.entity';

@Entity()
@Unique(['area', 'currencyCode'])
export class DeliveryAreaPrice extends VendureEntity {
  constructor(input?: DeepPartial<DeliveryAreaPrice>) {
    super(input);
  }

  @Index()
  @ManyToOne(() => DeliveryArea, area => area.prices, { onDelete: 'CASCADE' })
  area: DeliveryArea;

  @Column('varchar')
  currencyCode: CurrencyCode;

  @Money()
  price: number;
}
