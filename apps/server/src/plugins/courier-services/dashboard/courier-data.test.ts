import { describe, expect, it } from 'vitest';
import { readCourierShipmentStatus } from './courier-data';

describe('readCourierShipmentStatus', () => {
  it('reads Pathao status and update time', () => {
    expect(
      readCourierShipmentStatus({
        courierShipmentStatus: {
          status: 'Pickup Cancel',
          updatedAt: '07/12/2026',
        },
      }),
    ).toEqual({
      status: 'Pickup Cancel',
      updatedAt: '07/12/2026',
    });
  });

  it('rejects responses without a status', () => {
    expect(() =>
      readCourierShipmentStatus({
        courierShipmentStatus: { updatedAt: '07/12/2026' },
      }),
    ).toThrow('Invalid courier shipment status response');
  });
});
