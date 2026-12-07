import { DeepPartial } from '@vendure/common/lib/shared-types';
import {
  Channel,
  ChannelAware,
  LocaleString,
  Money,
  SoftDeletable,
  Translatable,
  VendureEntity,
} from '@vendure/core';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';
import { DeliveryAreaTranslation } from './delivery-area-translation.entity';
import { DeliveryAreaPrice } from './delivery-area-price.entity';

@Entity()
export class DeliveryArea extends VendureEntity
  implements Translatable, ChannelAware, SoftDeletable {
  constructor(input?: DeepPartial<DeliveryArea>) {
    super(input);
  }

  name: LocaleString;

  description: LocaleString;

  @Column({ default: true })
  enabled: boolean;

  @Money()
  price: number;

  @Column({ default: 0 })
  sortOrder: number;

  @Column({ type: 'timestamp', nullable: true })
  deletedAt: Date | null;

  @OneToMany(() => DeliveryAreaTranslation, t => t.base, { eager: true })
  translations: DeliveryAreaTranslation[];

  @OneToMany(() => DeliveryAreaPrice, p => p.area, { eager: true })
  prices: DeliveryAreaPrice[];

  @ManyToMany(() => Channel)
  @JoinTable()
  channels: Channel[];

  get isAvailable(): boolean {
    return this.enabled && this.deletedAt == null;
  }
}
