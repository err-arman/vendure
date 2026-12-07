import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { EntityId, Money, Order, VendureEntity } from '@vendure/core';
import { Column, Entity, Index, JoinColumn, ManyToOne, OneToOne } from 'typeorm';
import { DeliveryArea } from './delivery-area.entity';

@Entity()
export class OrderDelivery extends VendureEntity {
  constructor(input?: DeepPartial<OrderDelivery>) {
    super(input);
  }

  @EntityId()
  orderId: ID;

  @OneToOne(() => Order, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'orderId' })
  order: Order;

  @EntityId({ nullable: true })
  deliveryAreaId: ID | null;

  @Index()
  @ManyToOne(() => DeliveryArea, { nullable: true, onDelete: 'SET NULL' })
  deliveryArea: DeliveryArea | null;

  @Column()
  name: string;

  @Money()
  listPrice: number;

  @Column()
  listPriceIncludesTax: boolean;

  @Column('float')
  taxRate: number;

  @Money()
  priceWithTax: number;

  @EntityId()
  channelId: ID;

  @Column({ type: 'timestamp' })
  selectedAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  frozenAt: Date | null;
}
