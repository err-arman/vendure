import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { DeliveryArea } from './entities/delivery-area.entity';
import { DeliveryAreaPrice } from './entities/delivery-area-price.entity';
import { DeliveryAreaTranslation } from './entities/delivery-area-translation.entity';
import { OrderDelivery } from './entities/order-delivery.entity';
import { deliveryAreaPermission } from './permissions';
import { DeliveryAreaService } from './services/delivery-area.service';
import { DeliveryAreaAdminResolver } from './api/admin/delivery-area-admin.resolver';
import { deliveryAreaAdminSchema } from './api/admin/delivery-area-admin.schema.graphql';
import { deliveryAreaEligibilityChecker } from './config/delivery-area-eligibility-checker';
import { deliveryAreaCalculator } from './config/delivery-area-calculator';
import { OrderDeliverySnapshotSubscriber } from './subscribers/order-delivery-snapshot.subscriber';
import {
  DeliveryAreaShopResolver,
  SetOrderDeliveryAreaResultResolver,
} from './api/shop/delivery-area-shop.resolver';
import { OrderDeliveryEntityResolver } from './api/shop/order-delivery-entity.resolver';
import { deliveryAreaShopSchema } from './api/shop/delivery-area-shop.schema.graphql';

@VendurePlugin({
  imports: [PluginCommonModule],
  entities: [DeliveryArea, DeliveryAreaPrice, DeliveryAreaTranslation, OrderDelivery],
  providers: [DeliveryAreaService, OrderDeliverySnapshotSubscriber],
  exports: [DeliveryAreaService],
  adminApiExtensions: {
    schema: deliveryAreaAdminSchema,
    resolvers: [DeliveryAreaAdminResolver, OrderDeliveryEntityResolver],
  },
  shopApiExtensions: {
    schema: deliveryAreaShopSchema,
    resolvers: [
      DeliveryAreaShopResolver,
      SetOrderDeliveryAreaResultResolver,
      OrderDeliveryEntityResolver,
    ],
  },
  configuration: config => {
    config.authOptions.customPermissions = [
      ...(config.authOptions.customPermissions ?? []),
      deliveryAreaPermission,
    ];
    config.shippingOptions.shippingEligibilityCheckers = [
      ...(config.shippingOptions.shippingEligibilityCheckers ?? []),
      deliveryAreaEligibilityChecker,
    ];
    config.shippingOptions.shippingCalculators = [
      ...(config.shippingOptions.shippingCalculators ?? []),
      deliveryAreaCalculator,
    ];
    return config;
  },
  compatibility: '^3.7.1',
  dashboard: './dashboard/index.tsx',
})
export class DeliveryAreaPlugin {}
