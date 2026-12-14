import { RequestContext } from '@vendure/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PathaoProvider } from './pathao.provider';

describe('PathaoProvider.getShipmentStatus', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('returns Pathao’s human-readable status and update time', async () => {
    vi.stubEnv('PATHAO_API_URL', 'https://pathao.test');
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ data: { access_token: 'access-token' } }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            order_status: 'Pickup Cancel',
            order_status_slug: 'pickup_cancel',
            updated_at: '07/12/2026',
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await new PathaoProvider().getShipmentStatus(
      RequestContext.empty(),
      {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        username: 'merchant',
        password: 'password',
        storeId: '123',
      },
      'DE071226QNYGWN',
    );

    expect(result).toEqual({
      status: 'Pickup Cancel',
      updatedAt: '07/12/2026',
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://pathao.test/aladdin/api/v1/orders/DE071226QNYGWN/info',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('rejects Pathao responses without a delivery status', async () => {
    vi.stubEnv('PATHAO_API_URL', 'https://pathao.test');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ data: { access_token: 'access-token' } }),
      )
      .mockResolvedValueOnce(jsonResponse({ data: { updated_at: 'today' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new PathaoProvider().getShipmentStatus(
        RequestContext.empty(),
        {
          clientId: 'client-id',
          clientSecret: 'client-secret',
          username: 'merchant',
          password: 'password',
          storeId: '123',
        },
        'DE071226QNYGWN',
      ),
    ).rejects.toThrow('Pathao status response did not contain a delivery status');
  });
});

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
