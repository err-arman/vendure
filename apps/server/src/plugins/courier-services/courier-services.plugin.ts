import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { courierAdminSchema } from './api/admin/courier-admin.schema.graphql';
import { CourierAdminResolver } from './api/admin/courier-admin.resolver';
import { CourierBookingAttempt } from './entities/courier-booking-attempt.entity';
import { CourierCredentials } from './entities/courier-credentials.entity';
import { createCourierFulfillmentHandlers } from './handlers/courier-fulfillment-handler';
import { courierSettingsPermission } from './permissions';
import { CourierService } from './services/courier.service';

@VendurePlugin({
  imports: [PluginCommonModule],
  entities: [CourierCredentials, CourierBookingAttempt],
  providers: [CourierService],
  adminApiExtensions: {
    schema: courierAdminSchema,
    resolvers: [CourierAdminResolver],
  },
  configuration: config => {
    config.authOptions.customPermissions = [
      ...(config.authOptions.customPermissions ?? []),
      courierSettingsPermission,
    ];
    config.shippingOptions.fulfillmentHandlers = [
      ...config.shippingOptions.fulfillmentHandlers,
      ...createCourierFulfillmentHandlers(),
    ];
    return config;
  },
  compatibility: '^3.7.1',
  dashboard: './dashboard/index.tsx',
})
export class CourierServicesPlugin {}
