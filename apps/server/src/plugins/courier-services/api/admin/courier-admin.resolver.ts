import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, ID, Permission, RequestContext } from '@vendure/core';
import { courierSettingsPermission } from '../../permissions';
import { CourierService } from '../../services/courier.service';

interface SaveCourierCredentialsInput {
  providerCode: string;
  values: Array<{ name: string; value: string }>;
}

@Resolver()
export class CourierAdminResolver {
  constructor(private courierService: CourierService) {}

  @Query()
  @Allow(courierSettingsPermission.Read, Permission.UpdateOrder)
  courierProviders() {
    return this.courierService.listProviders();
  }

  @Query()
  @Allow(courierSettingsPermission.Read, Permission.UpdateOrder)
  courierConnections(@Ctx() ctx: RequestContext) {
    return this.courierService.connections(ctx);
  }

  @Query()
  @Allow(courierSettingsPermission.Read, Permission.UpdateOrder)
  courierLocations(
    @Ctx() ctx: RequestContext,
    @Args()
    args: { providerCode: string; level: string; parentId?: ID },
  ) {
    return this.courierService.locations(
      ctx,
      args.providerCode,
      args.level,
      args.parentId != null ? String(args.parentId) : undefined,
    );
  }

  @Query()
  @Allow(Permission.UpdateOrder)
  courierBookingStatus(
    @Ctx() ctx: RequestContext,
    @Args() args: { providerCode: string; orderId: ID },
  ) {
    return this.courierService.bookingStatus(
      ctx,
      args.providerCode,
      args.orderId,
    );
  }

  @Query()
  @Allow(Permission.UpdateOrder)
  courierShipmentStatus(
    @Ctx() ctx: RequestContext,
    @Args() args: { providerCode: string; orderId: ID },
  ) {
    return this.courierService.shipmentStatus(
      ctx,
      args.providerCode,
      args.orderId,
    );
  }

  @Mutation()
  @Allow(courierSettingsPermission.Update)
  saveCourierCredentials(
    @Ctx() ctx: RequestContext,
    @Args() args: { input: SaveCourierCredentialsInput },
  ) {
    const values: Record<string, string> = {};
    for (const entry of args.input.values) {
      values[entry.name] = entry.value;
    }
    return this.courierService.saveCredentials(
      ctx,
      args.input.providerCode,
      values,
    );
  }

  @Mutation()
  @Allow(courierSettingsPermission.Update)
  removeCourierCredentials(
    @Ctx() ctx: RequestContext,
    @Args() args: { providerCode: string },
  ) {
    return this.courierService.removeCredentials(ctx, args.providerCode);
  }

  @Mutation()
  @Allow(Permission.UpdateOrder)
  clearCourierBookingAttempt(
    @Ctx() ctx: RequestContext,
    @Args() args: { providerCode: string; orderId: ID },
  ) {
    return this.courierService.clearBookingAttempt(
      ctx,
      args.providerCode,
      args.orderId,
    );
  }

  @Mutation()
  @Allow(Permission.UpdateOrder)
  releaseCourierBooking(
    @Ctx() ctx: RequestContext,
    @Args() args: { providerCode: string; orderId: ID },
  ) {
    return this.courierService.releaseCourierBooking(
      ctx,
      args.providerCode,
      args.orderId,
    );
  }
}
