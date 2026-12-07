import { Args, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { ID } from '@vendure/common/lib/shared-types';
import { Allow, Ctx, RequestContext, Transaction } from '@vendure/core';
import { DeliveryArea } from '../../entities/delivery-area.entity';
import { deliveryAreaPermission } from '../../permissions';
import { DeliveryAreaService } from '../../services/delivery-area.service';

@Resolver()
export class DeliveryAreaAdminResolver {
  constructor(private deliveryAreaService: DeliveryAreaService) {}

  @Query()
  @Allow(deliveryAreaPermission.Read)
  deliveryAreas(
    @Ctx() ctx: RequestContext,
    @Args() args: { options?: any; includeArchived?: boolean },
  ) {
    return this.deliveryAreaService.findAll(ctx, args.options, args.includeArchived);
  }

  @Query()
  @Allow(deliveryAreaPermission.Read)
  deliveryArea(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
    return this.deliveryAreaService.findOne(ctx, args.id);
  }

  @Transaction()
  @Mutation()
  @Allow(deliveryAreaPermission.Create)
  createDeliveryArea(
    @Ctx() ctx: RequestContext,
    @Args() args: { input: any },
  ) {
    return this.deliveryAreaService.create(ctx, args.input);
  }

  @Transaction()
  @Mutation()
  @Allow(deliveryAreaPermission.Update)
  updateDeliveryArea(
    @Ctx() ctx: RequestContext,
    @Args() args: { input: any },
  ) {
    return this.deliveryAreaService.update(ctx, args.input);
  }

  @Transaction()
  @Mutation()
  @Allow(deliveryAreaPermission.Delete)
  deleteDeliveryArea(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
    return this.deliveryAreaService.softDelete(ctx, args.id);
  }

  @Mutation()
  @Allow(deliveryAreaPermission.Update)
  async repairDeliveryShippingMethod(@Ctx() ctx: RequestContext) {
    await this.deliveryAreaService.ensureDeliveryShippingMethod(ctx);
    return true;
  }

  @ResolveField()
  priceWithTax(@Ctx() ctx: RequestContext, @Parent() area: DeliveryArea) {
    return this.deliveryAreaService.resolvePrice(area, ctx.currencyCode);
  }

  @ResolveField()
  isAvailable(@Parent() area: DeliveryArea) {
    return area.enabled && area.deletedAt == null;
  }

  @ResolveField()
  activeOrderCount() {
    return 0;
  }

  @ResolveField()
  prices(@Parent() area: DeliveryArea) {
    return area.prices ?? [];
  }
}
