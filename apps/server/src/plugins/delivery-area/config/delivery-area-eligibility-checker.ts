import {
  Injector,
  ShippingEligibilityChecker,
} from '@vendure/core';
import { DeliveryAreaService } from '../services/delivery-area.service';
import { DELIVERY_ELIGIBILITY_CHECKER_CODE } from '../constants';

let deliveryAreaService: DeliveryAreaService;

export const deliveryAreaEligibilityChecker = new ShippingEligibilityChecker({
  code: DELIVERY_ELIGIBILITY_CHECKER_CODE,
  description: [{ languageCode: 'en' as any, value: 'Checks the selected delivery area' }],
  args: {},
  init: async (injector: Injector) => {
    deliveryAreaService = injector.get(DeliveryAreaService);
  },
  check: async (ctx, order) => {
    if (!deliveryAreaService) {
      return false;
    }
    const snapshot = await deliveryAreaService.getOrderDelivery(ctx, order.id);
    if (!snapshot) {
      return false;
    }
    if (!order.active) {
      return true;
    }
    return !!(
      snapshot.deliveryAreaId &&
      await deliveryAreaService.findOneActiveInChannel(ctx, snapshot.deliveryAreaId)
    );
  },
});
