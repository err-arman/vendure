export interface CourierCredentialField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'number';
  required: boolean;
  placeholder?: string | null;
  help?: string | null;
}

export interface CourierLocationLevel {
  key: string;
  label: string;
  parent?: string | null;
  required: boolean;
}

export interface CourierProviderInfo {
  code: string;
  name: string;
  description: string;
  credentialFields: CourierCredentialField[];
  locationLevels: CourierLocationLevel[];
}

export interface CourierMetadataEntry {
  key: string;
  value: string;
}

export interface CourierConnectionStatus {
  providerCode: string;
  configured: boolean;
  metadata: CourierMetadataEntry[];
}

export interface CourierLocationOption {
  id: string;
  name: string;
}

export interface CourierBookingStatus {
  state: string;
  trackingCode: string | null;
  canClear: boolean;
}

export interface CourierShipmentStatus {
  status: string;
  updatedAt: string | null;
}

export function readCourierProviders(value: unknown): CourierProviderInfo[] {
  const entries = readArrayField(value, 'courierProviders');
  return entries.map(entry => {
    if (
      !isRecord(entry) ||
      typeof entry.code !== 'string' ||
      typeof entry.name !== 'string' ||
      typeof entry.description !== 'string'
    ) {
      throw new Error('Invalid courier provider response');
    }
    return {
      code: entry.code,
      name: entry.name,
      description: entry.description,
      credentialFields: readArray(entry.credentialFields).map(
        readCredentialField,
      ),
      locationLevels: readArray(entry.locationLevels).map(readLocationLevel),
    };
  });
}

export function readCourierConnections(value: unknown): CourierConnectionStatus[] {
  return readArrayField(value, 'courierConnections').map(entry =>
    toConnection(entry),
  );
}

export function readCourierConnection(
  value: unknown,
  field: string,
): CourierConnectionStatus {
  if (!isRecord(value)) {
    throw new Error('Invalid courier connection response');
  }
  return toConnection(value[field]);
}

export function readCourierLocations(value: unknown): CourierLocationOption[] {
  return readArrayField(value, 'courierLocations').map(entry => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.name !== 'string'
    ) {
      throw new Error('Invalid courier location response');
    }
    return { id: entry.id, name: entry.name };
  });
}

export function readCourierBookingStatus(
  value: unknown,
  field = 'courierBookingStatus',
): CourierBookingStatus {
  if (!isRecord(value) || !isRecord(value[field])) {
    throw new Error('Invalid courier booking status response');
  }
  const status = value[field];
  if (
    typeof status.state !== 'string' ||
    typeof status.canClear !== 'boolean'
  ) {
    throw new Error('Invalid courier booking status response');
  }
  return {
    state: status.state,
    trackingCode: optionalString(
      status.trackingCode,
      'Invalid courier booking status response',
    ),
    canClear: status.canClear,
  };
}

export function readCourierShipmentStatus(
  value: unknown,
  field = 'courierShipmentStatus',
): CourierShipmentStatus {
  if (!isRecord(value) || !isRecord(value[field])) {
    throw new Error('Invalid courier shipment status response');
  }
  const status = value[field];
  if (typeof status.status !== 'string' || !status.status.trim()) {
    throw new Error('Invalid courier shipment status response');
  }
  return {
    status: status.status,
    updatedAt: optionalString(
      status.updatedAt,
      'Invalid courier shipment status response',
    ),
  };
}

export function readFulfillmentResult(
  value: unknown,
):
  | { success: true; trackingCode: string | null }
  | { success: false; message: string } {
  if (!isRecord(value) || !isRecord(value.addFulfillmentToOrder)) {
    throw new Error('Invalid fulfillment response');
  }
  const result = value.addFulfillmentToOrder;
  if (result.__typename === 'Fulfillment') {
    return {
      success: true,
      trackingCode: optionalString(result.trackingCode, 'Invalid fulfillment response'),
    };
  }
  if (typeof result.message === 'string') {
    return { success: false, message: result.message };
  }
  throw new Error('Vendure could not create the courier fulfillment');
}

export function formatMetadata(metadata: CourierMetadataEntry[]): string {
  if (metadata.length === 0) {
    return '—';
  }
  return metadata
    .map(entry => {
      const label =
        entry.key === 'storeId' ? 'Store ID' : humanize(entry.key);
      return `${label}: ${entry.value}`;
    })
    .join(' · ');
}

function readCredentialField(entry: unknown): CourierCredentialField {
  if (
    !isRecord(entry) ||
    typeof entry.name !== 'string' ||
    typeof entry.label !== 'string' ||
    typeof entry.required !== 'boolean' ||
    (entry.type !== 'text' &&
      entry.type !== 'password' &&
      entry.type !== 'number')
  ) {
    throw new Error('Invalid courier credential field response');
  }
  return {
    name: entry.name,
    label: entry.label,
    type: entry.type,
    required: entry.required,
    placeholder: optionalString(entry.placeholder, 'Invalid courier credential field response'),
    help: optionalString(entry.help, 'Invalid courier credential field response'),
  };
}

function readLocationLevel(entry: unknown): CourierLocationLevel {
  if (
    !isRecord(entry) ||
    typeof entry.key !== 'string' ||
    typeof entry.label !== 'string' ||
    typeof entry.required !== 'boolean'
  ) {
    throw new Error('Invalid courier location level response');
  }
  return {
    key: entry.key,
    label: entry.label,
    parent: optionalString(entry.parent, 'Invalid courier location level response'),
    required: entry.required,
  };
}

function toConnection(value: unknown): CourierConnectionStatus {
  if (
    !isRecord(value) ||
    typeof value.providerCode !== 'string' ||
    typeof value.configured !== 'boolean'
  ) {
    throw new Error('Invalid courier connection response');
  }
  return {
    providerCode: value.providerCode,
    configured: value.configured,
    metadata: readArray(value.metadata).map(entry => {
      if (
        !isRecord(entry) ||
        typeof entry.key !== 'string' ||
        typeof entry.value !== 'string'
      ) {
        throw new Error('Invalid courier metadata response');
      }
      return { key: entry.key, value: entry.value };
    }),
  };
}

function readArrayField(value: unknown, field: string): unknown[] {
  if (!isRecord(value)) {
    throw new Error('Invalid courier response');
  }
  return readArray(value[field]);
}

function readArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error('Invalid courier response');
  }
  return value;
}

function optionalString(
  value: unknown,
  message: string,
): string | null {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return null;
  }
  throw new Error(message);
}

function humanize(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, character => character.toUpperCase());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
