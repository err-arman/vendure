import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { EntityId, VendureEntity } from '@vendure/core';
import { Column, Entity, Unique } from 'typeorm';

/**
 * One saved courier connection per channel and provider.
 *
 * `providerCode` matches a provider registered in `providers/index.ts`, so adding
 * RedX or Steadfast later does not require a new table or new entity class.
 */
@Entity()
@Unique('UQ_courier_credentials_channel_provider', ['channelId', 'providerCode'])
export class CourierCredentials extends VendureEntity {
  constructor(input?: DeepPartial<CourierCredentials>) {
    super(input);
  }

  @EntityId()
  channelId: ID;

  @Column('varchar')
  providerCode: string;

  /**
   * Non-secret display values (for Pathao this is the store ID). Stored in
   * plain text because the list page shows it without touching the secret.
   */
  @Column({ type: 'jsonb', default: () => "'{}'" })
  metadata: Record<string, string>;

  @Column({ type: 'text', select: false })
  encryptedCredentials: string;
}
