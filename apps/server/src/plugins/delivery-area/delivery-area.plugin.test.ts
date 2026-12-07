import { describe, expect, it } from 'vitest';
import { deliveryAreaPermission } from './permissions';
import { DELIVERY_METHOD_CODE } from './constants';
import { deliveryAreaShopSchema } from './api/shop/delivery-area-shop.schema.graphql';
import {
  DeliveryAreaConfigurationError,
  DeliveryAreaIneligibleError,
  DeliveryAreaNotFoundError,
} from './api/shop/delivery-area-errors';

describe('DeliveryAreaPlugin groundwork', () => {
  it('registers named CRUD permissions', () => {
    const metadata = deliveryAreaPermission.getMetadata();
    expect(metadata.map(permission => permission.name)).toEqual(
      expect.arrayContaining([
        'CreateDeliveryArea',
        'ReadDeliveryArea',
        'UpdateDeliveryArea',
        'DeleteDeliveryArea',
      ]),
    );
  });

  it('uses the named hidden shipping method code', () => {
    expect(DELIVERY_METHOD_CODE).toBe('delivery-area-shipping');
  });

  it('exposes a mutation input with only deliveryAreaId', () => {
    const schema = deliveryAreaShopSchema.loc?.source.body ?? '';
    expect(schema).toContain('input SetOrderDeliveryAreaInput');
    expect(schema).toContain('deliveryAreaId: ID!');
    expect(schema).not.toMatch(/SetOrderDeliveryAreaInput[\s\S]*price:/);
  });

  it('defines the delivery-area shop error union types', () => {
    expect(new DeliveryAreaNotFoundError().__typename).toBe('DeliveryAreaNotFoundError');
    expect(new DeliveryAreaIneligibleError('Unavailable').__typename).toBe('DeliveryAreaIneligibleError');
    expect(new DeliveryAreaConfigurationError().__typename).toBe('DeliveryAreaConfigurationError');
  });
});
