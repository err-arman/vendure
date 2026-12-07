import { RequestContext } from '@vendure/core';
import type { DeepPartial } from '@vendure/common/lib/shared-types';
import type { TransactionalConnection } from '@vendure/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourierCredentials } from '../entities/courier-credentials.entity';
import { CourierService } from './courier.service';

const previousEncryptionKey = process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;

describe('CourierService.saveCredentials', () => {
  beforeEach(() => {
    process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY = 'a'.repeat(64);
  });

  afterEach(() => {
    if (previousEncryptionKey === undefined) {
      delete process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
    } else {
      process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY = previousEncryptionKey;
    }
  });

  it('requires and returns a store name with connection metadata', async () => {
    const { service, getStoredRecord } = createService();
    const ctx = RequestContext.empty();

    await expect(
      service.saveCredentials(ctx, 'pathao', {
        ...pathaoCredentials,
        storeName: '  ',
      }),
    ).rejects.toThrow('Store name is required');

    const status = await service.saveCredentials(ctx, 'pathao', {
      ...pathaoCredentials,
      storeName: '  Main Dhaka Store  ',
    });

    expect(status.configured).toBe(true);
    expect(status.metadata).toContainEqual({
      key: 'storeName',
      value: 'Main Dhaka Store',
    });
    expect(getStoredRecord()?.metadata.storeName).toBe('Main Dhaka Store');
  });
});

describe('CourierService.shipmentStatus', () => {
  it('only looks up a booking attempt for the active channel', async () => {
    const findOne = vi.fn().mockResolvedValue(null);
    const connection = {
      getRepository: () => ({ findOne }),
    } as unknown as TransactionalConnection;
    const service = new CourierService(connection);
    const ctx = RequestContext.empty();

    await expect(
      service.shipmentStatus(ctx, 'pathao', 'order-1'),
    ).rejects.toThrow('No booked Pathao shipment was found for this order');

    expect(findOne).toHaveBeenCalledWith({
      where: {
        channelId: ctx.channelId,
        providerCode: 'pathao',
        orderId: 'order-1',
      },
    });
  });
});

const pathaoCredentials = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  username: 'merchant',
  password: 'merchant-password',
  storeId: '123',
};

function createService() {
  let storedRecord: CourierCredentials | undefined;
  const repository = {
    findOne: async () => storedRecord ?? null,
    create: (input: DeepPartial<CourierCredentials>) =>
      new CourierCredentials(input),
    save: async (record: CourierCredentials) => {
      storedRecord = record;
      return record;
    },
  };
  const connection = {
    getRepository: () => repository,
  } as unknown as TransactionalConnection;

  return {
    service: new CourierService(connection),
    getStoredRecord: () => storedRecord,
  };
}
