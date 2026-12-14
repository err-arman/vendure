import { RequestContext, VendureEntityEvent } from '@vendure/core';
import { DeliveryArea } from '../entities/delivery-area.entity';

export type DeliveryAreaEventType = 'created' | 'updated' | 'deleted';

export class DeliveryAreaEvent extends VendureEntityEvent<DeliveryArea, DeliveryAreaEventType> {
  constructor(
    ctx: RequestContext,
    entity: DeliveryArea,
    type: DeliveryAreaEventType,
  ) {
    super(entity, type, ctx);
  }
}
