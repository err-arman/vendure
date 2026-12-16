import { RequestContext } from '@vendure/core';
import type { DeepPartial } from '@vendure/common/lib/shared-types';
import type { FulfillmentService, TransactionalConnection } from '@vendure/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourierBookingAttempt } from '../entities/courier-booking-attempt.entity';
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
    const service = new CourierService(
      connection,
      {} as unknown as FulfillmentService,
    );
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

describe('CourierService.releaseCourierBooking', () => {
  it('cancels a pending fulfillment and clears the booked attempt', async () => {
    const { service, update, transitionToState } = createReleaseService({
      attemptState: 'BOOKED',
      fulfillmentStates: ['Pending'],
    });

    const status = await service.releaseCourierBooking(
      RequestContext.empty(),
      'pathao',
      '1',
    );

    expect(transitionToState).toHaveBeenCalledWith(
      expect.anything(),
      'fulfillment-1',
      'Cancelled',
    );
    expect(update).toHaveBeenCalledWith(
      { id: 7, state: 'BOOKED' },
      { state: 'CLEARED', trackingCode: null },
    );
    expect(status.state).toBe('CLEARED');
  });

  it('refuses to release a fulfillment that is already shipped', async () => {
    const { service, update, transitionToState } = createReleaseService({
      attemptState: 'BOOKED',
      fulfillmentStates: ['Shipped'],
    });

    await expect(
      service.releaseCourierBooking(RequestContext.empty(), 'pathao', '1'),
    ).rejects.toThrow('already Shipped');

    expect(transitionToState).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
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
    service: new CourierService(
      connection,
      {} as unknown as FulfillmentService,
    ),
    getStoredRecord: () => storedRecord,
  };
}

function createReleaseService(options: {
  attemptState: 'BOOKED' | 'PENDING';
  fulfillmentStates: string[];
}) {
  const attempt = {
    id: 7,
    channelId: 1,
    providerCode: 'pathao',
    orderId: '1',
    attemptToken: 'attempt-token',
    state: options.attemptState,
    trackingCode: 'DE161226AC9MBA',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const update = vi
    .fn()
    .mockImplementation(
      async (
        _criteria: Record<string, unknown>,
        patch: Record<string, unknown>,
      ) => {
        Object.assign(attempt, patch);
        return { affected: 1 };
      },
    );
  const bookingRepository = {
    findOne: vi.fn().mockImplementation(async () => attempt),
    update,
  };
  const fulfillments = options.fulfillmentStates.map((state, index) => ({
    id: `fulfillment-${index + 1}`,
    state,
  }));
  const queryBuilder = {
    innerJoin: () => queryBuilder,
    where: () => queryBuilder,
    andWhere: () => queryBuilder,
    getMany: async () => fulfillments,
  };
  const connection = {
    rawConnection: { getRepository: () => bookingRepository },
    getRepository: (_ctx: unknown, entity: unknown) =>
      entity === CourierBookingAttempt
        ? bookingRepository
        : { createQueryBuilder: () => queryBuilder },
  } as unknown as TransactionalConnection;
  const transitionToState = vi
    .fn()
    .mockImplementation(async (_ctx: unknown, id: string, state: string) => ({
      fulfillment: { id, state },
      orders: [],
      fromState: 'Pending',
      toState: state,
    }));

  return {
    service: new CourierService(
      connection,
      { transitionToState } as unknown as FulfillmentService,
    ),
    update,
    transitionToState,
  };
}
