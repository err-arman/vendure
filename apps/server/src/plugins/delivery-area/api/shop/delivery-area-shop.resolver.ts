import { Args, Mutation, Query, ResolveField, Resolver, Root } from '@nestjs/graphql';
import {
  ActiveOrderService,
  Allow,
  Ctx,
  ErrorResult,
  isGraphQlErrorResult,
  NoActiveOrderError,
  Order,
  OrderModificationError,
  Permission,
  RequestContext,
  Transaction,
} from '@vendure/core';
import { DeliveryAreaService } from '../../services/delivery-area.service';
import {
  DeliveryAreaConfigurationError,
  DeliveryAreaIneligibleError,
  DeliveryAreaNotFoundError,
} from './delivery-area-errors';

@Resolver()
export class DeliveryAreaShopResolver {
  constructor(
    private deliveryAreaService: DeliveryAreaService,
    private activeOrderService: ActiveOrderService,
  ) {}

  @Query()
  activeDeliveryAreas(@Ctx() ctx: RequestContext) {
    return this.deliveryAreaService.findActiveQuotes(ctx);
  }

  @Transaction()
  @Mutation()
  @Allow(Permission.Owner)
  async setOrderDeliveryArea(
    @Ctx() ctx: RequestContext,
    @Args() args: { input: { deliveryAreaId: string } },
  ) {
    if (!ctx.authorizedAsOwnerOnly) {
      return new NoActiveOrderError();
    }
    const order = await this.activeOrderService.getActiveOrder(ctx, undefined);
    if (!order) {
      return new NoActiveOrderError();
    }
    return this.deliveryAreaService.setOrderDeliveryArea(
      ctx,
      order,
      args.input.deliveryAreaId,
    );
  }
}

@Resolver('SetOrderDeliveryAreaResult')
export class SetOrderDeliveryAreaResultResolver {
  @ResolveField('__resolveType')
  resolveType(@Root() value: Order | ErrorResult): string {
    return isGraphQlErrorResult(value) ? value.__typename : 'Order';
  }
}
