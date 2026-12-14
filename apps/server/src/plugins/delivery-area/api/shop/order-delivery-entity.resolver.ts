import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Ctx, Order, RequestContext } from '@vendure/core';
import { DeliveryAreaService } from '../../services/delivery-area.service';

@Resolver('Order')
export class OrderDeliveryEntityResolver {
  constructor(private deliveryAreaService: DeliveryAreaService) {}

  @ResolveField()
  deliveryArea(@Ctx() ctx: RequestContext, @Parent() order: Order) {
    return this.deliveryAreaService.getSnapshotForOrder(ctx, order.id);
  }
}
