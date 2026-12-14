import {
  ShippingCalculator,
  Injector,
} from '@vendure/core';
import { DeliveryAreaService } from '../services/delivery-area.service';
import { DELIVERY_CALCULATOR_CODE } from '../constants';

let deliveryAreaService: DeliveryAreaService;

export const deliveryAreaCalculator = new ShippingCalculator({
  code: DELIVERY_CALCULATOR_CODE,
  description: [{ languageCode: 'en' as any, value: 'Calculates the selected delivery area charge' }],
  args: {},
  init: async (injector: Injector) => {
    deliveryAreaService = injector.get(DeliveryAreaService);
  },
  calculate: async (ctx, order) => {
    if (!deliveryAreaService) {
      return undefined;
    }
    const snapshot = await deliveryAreaService.getOrderDelivery(ctx, order.id);
    if (!snapshot) {
      return undefined;
    }
    if (snapshot.deliveryAreaId) {
      const area = await deliveryAreaService.findOneActiveInChannel(
        ctx,
        snapshot.deliveryAreaId,
      );
      if (area) {
        const price = deliveryAreaService.resolvePrice(area, ctx.currencyCode);
        return {
          price,
          priceIncludesTax: true,
          taxRate: 0,
          metadata: {
            deliveryAreaId: area.id,
            deliveryAreaName: area.name,
          },
        };
      }
    }
    if (!order.active) {
      return {
        price: snapshot.listPrice,
        priceIncludesTax: snapshot.listPriceIncludesTax,
        taxRate: snapshot.taxRate,
        metadata: {
          deliveryAreaId: snapshot.deliveryAreaId,
          deliveryAreaName: snapshot.name,
        },
      };
    }
    return undefined;
  },
});
