import { OrderLineInput } from '@vendure/common/lib/generated-types';
import { Order, RequestContext } from '@vendure/core';

/**
 * Describes one credential input the dashboard must render for a provider.
 * Keeping this on the provider means the settings form is fully data-driven.
 */
export interface CourierCredentialField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'number';
  required: boolean;
  placeholder?: string;
  help?: string;
}

/**
 * One level of a provider's location hierarchy, e.g. city -> zone -> area.
 * `key` is also used as the Vendure fulfillment-handler argument name.
 */
export interface CourierLocationLevel {
  key: string;
  label: string;
  parent?: string;
  required: boolean;
}

export interface CourierLocation {
  id: string;
  name: string;
}

export interface CourierProviderInfo {
  code: string;
  name: string;
  description: string;
  credentialFields: CourierCredentialField[];
  locationLevels: CourierLocationLevel[];
}

export type CourierCredentials = Record<string, string>;
export type CourierMetadata = Record<string, string>;

export interface CourierBookingInput {
  order: Order;
  lines: OrderLineInput[];
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  amountToCollect: number;
  itemWeightKg: number;
  /** Values keyed by `CourierLocationLevel.key`. */
  location: Record<string, string>;
}

export interface CourierBookingResult {
  trackingCode: string;
}

export interface CourierShipmentStatus {
  status: string;
  updatedAt: string | null;
}

/**
 * The seam every courier integration implements. Adding RedX or Steadfast
 * later means writing one object that satisfies this interface and registering
 * it in `providers/index.ts`; the service, admin API, dashboard and
 * fulfillment handler are shared.
 */
export interface CourierProvider {
  readonly info: CourierProviderInfo;

  /**
   * Validates and normalizes raw dashboard input. Throw `UserInputError` for
   * user-fixable problems.
   */
  normalizeCredentials(input: Record<string, unknown>): CourierCredentials;

  /** Non-secret values shown in the courier list (e.g. store ID). */
  getMetadata(credentials: CourierCredentials): CourierMetadata;

  getLocations(
    ctx: RequestContext,
    credentials: CourierCredentials,
    level: string,
    parentId?: string,
  ): Promise<CourierLocation[]>;

  validateBooking(
    ctx: RequestContext,
    credentials: CourierCredentials,
    input: CourierBookingInput,
  ): void | Promise<void>;

  bookShipment(
    ctx: RequestContext,
    credentials: CourierCredentials,
    input: CourierBookingInput,
  ): Promise<CourierBookingResult>;

  getShipmentStatus?(
    ctx: RequestContext,
    credentials: CourierCredentials,
    trackingCode: string,
  ): Promise<CourierShipmentStatus>;

  /** Drop any cached provider token for the context's channel. */
  clearTokenCache?(ctx: RequestContext): void;
}
