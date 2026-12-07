import { LanguageCode } from '@vendure/common/lib/generated-types';
import { FulfillmentHandler, Injector } from '@vendure/core';
import { courierProviders } from '../providers';
import { CourierLocationLevel } from '../providers/courier-provider';
import { CourierService } from '../services/courier.service';

type FulfillmentHandlerArgs = NonNullable<
  ConstructorParameters<typeof FulfillmentHandler>[0]['args']
>;

function buildBookingArgs(
  levels: CourierLocationLevel[],
): FulfillmentHandlerArgs {
  const args: FulfillmentHandlerArgs = {
    recipientName: { type: 'string', required: true },
    recipientPhone: { type: 'string', required: true },
    recipientAddress: { type: 'string', required: true },
    amountToCollect: { type: 'int', required: true, defaultValue: 0 },
    itemWeightKg: { type: 'float', required: true, defaultValue: 0.5 },
  };
  for (const level of levels) {
    args[level.key] = { type: 'string', required: level.required };
  }
  return args;
}

/**
 * Creates one Vendure fulfillment handler per registered courier provider.
 *
 * The handler code is the provider code (e.g. `pathao`), which is also what the
 * duplicate-booking guard queries. Adding a provider to `courierProviders`
 * automatically exposes a matching handler.
 */
export function createCourierFulfillmentHandlers(): FulfillmentHandler[] {
  return courierProviders.map(provider => {
    let courierService: CourierService | undefined;
    return new FulfillmentHandler({
      code: provider.info.code,
      description: [
        {
          languageCode: LanguageCode.en,
          value: provider.info.description,
        },
      ],
      args: buildBookingArgs(provider.info.locationLevels),
      init: (injector: Injector) => {
        courierService = injector.get(CourierService);
      },
      createFulfillment: (ctx, orders, lines, args) => {
        if (!courierService) {
          throw new Error(
            `${provider.info.name} fulfillment handler is not initialized`,
          );
        }
        return courierService.createFulfillment(
          ctx,
          provider.info.code,
          orders,
          lines,
          args,
        );
      },
    });
  });
}
