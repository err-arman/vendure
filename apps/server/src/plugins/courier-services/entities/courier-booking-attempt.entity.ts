import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { EntityId, VendureEntity } from '@vendure/core';
import { Column, Entity, Unique } from 'typeorm';

export type CourierBookingAttemptState =
  | 'PENDING'
  | 'BOOKED'
  | 'UNKNOWN'
  | 'CLEARED';

/**
 * Tracks one in-flight or completed booking per channel, provider and order.
 *
 * The unique constraint prevents two staff members (or two browser tabs) from
 * creating the same external shipment twice.
 */
@Entity()
@Unique('UQ_courier_booking_channel_provider_order', [
  'channelId',
  'providerCode',
  'orderId',
])
export class CourierBookingAttempt extends VendureEntity {
  constructor(input?: DeepPartial<CourierBookingAttempt>) {
    super(input);
  }

  @EntityId()
  channelId: ID;

  @Column('varchar')
  providerCode: string;

  @EntityId()
  orderId: ID;

  @Column('varchar')
  attemptToken: string;

  @Column('varchar')
  state: CourierBookingAttemptState;

  @Column('varchar', { nullable: true })
  trackingCode: string | null;
}
