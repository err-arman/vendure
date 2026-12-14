import { ErrorResult } from '@vendure/core';

export class DeliveryAreaNotFoundError extends ErrorResult {
  readonly __typename = 'DeliveryAreaNotFoundError';
  readonly errorCode = 'DELIVERY_AREA_NOT_FOUND_ERROR';
  readonly message: string;

  constructor(message = 'Delivery area not found') {
    super();
    this.message = message;
  }
}

export class DeliveryAreaIneligibleError extends ErrorResult {
  readonly __typename = 'DeliveryAreaIneligibleError';
  readonly errorCode = 'DELIVERY_AREA_INELIGIBLE_ERROR';
  readonly message: string;
  readonly reason?: string;

  constructor(message: string, reason?: string) {
    super();
    this.message = message;
    this.reason = reason;
  }
}

export class DeliveryAreaConfigurationError extends ErrorResult {
  readonly __typename = 'DeliveryAreaConfigurationError';
  readonly errorCode = 'DELIVERY_AREA_CONFIGURATION_ERROR';
  readonly message: string;

  constructor(message = 'Delivery shipping method is not configured') {
    super();
    this.message = message;
  }
}
