import { describe, expect, it } from 'vitest';
import { decryptCourierCredentials, encryptCourierCredentials } from './crypto';
import { createCourierFulfillmentHandlers } from './handlers/courier-fulfillment-handler';
import { courierProviders, findCourierProvider } from './providers';

describe('CourierServicesPlugin', () => {
  it('encrypts channel credentials at rest and decrypts them with the deployment key', () => {
    const secret = JSON.stringify({
      clientId: 'pathao-client',
      clientSecret: 'client-secret-value',
      username: 'merchant@example.test',
      password: 'merchant-password',
    });
    const key = 'a'.repeat(64);
    const encrypted = encryptCourierCredentials(secret, key);

    expect(encrypted).not.toContain('client-secret-value');
    expect(encrypted).not.toContain('merchant-password');
    expect(decryptCourierCredentials(encrypted, key)).toBe(secret);
  });

  it('rejects credentials encrypted with a different deployment key', () => {
    const encrypted = encryptCourierCredentials('secret', 'a'.repeat(64));

    expect(() => decryptCourierCredentials(encrypted, 'b'.repeat(64))).toThrow();
  });

  it('registers Pathao as a courier provider', () => {
    const pathao = findCourierProvider('pathao');

    expect(pathao?.info.name).toBe('Pathao');
    expect(pathao?.info.locationLevels.map(level => level.key)).toEqual([
      'cityId',
      'zoneId',
      'areaId',
    ]);
  });

  it('creates one fulfillment handler per registered provider', () => {
    const handlers = createCourierFulfillmentHandlers();

    expect(handlers.map(handler => handler.code)).toEqual(
      courierProviders.map(provider => provider.info.code),
    );
  });

  it('builds fulfillment-handler args from the provider location levels', () => {
    const [handler] = createCourierFulfillmentHandlers();

    expect(handler.args).toMatchObject({
      recipientName: { type: 'string', required: true },
      recipientPhone: { type: 'string', required: true },
      recipientAddress: { type: 'string', required: true },
      cityId: { type: 'string', required: true },
      zoneId: { type: 'string', required: true },
      areaId: { type: 'string', required: false },
    });
  });
});
