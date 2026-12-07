import { CourierProvider } from './courier-provider';
import { PathaoProvider } from './pathao/pathao.provider';

/**
 * The single place where courier integrations are registered.
 *
 * To add RedX or Steadfast later, implement `CourierProvider` and append the
 * instance here. The service, GraphQL API, dashboard list, credential form and
 * fulfillment handler all pick it up automatically.
 */
export const courierProviders: CourierProvider[] = [new PathaoProvider()];

export function findCourierProvider(
  code: string,
): CourierProvider | undefined {
  return courierProviders.find(provider => provider.info.code === code);
}

export * from './courier-provider';
