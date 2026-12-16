import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  api,
  useLocalFormat,
} from '@vendure/dashboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getRemainingDueMinorUnits } from './cod-amount';
import {
  CourierBookingStatus,
  CourierConnectionStatus,
  CourierLocationLevel,
  CourierLocationOption,
  CourierProviderInfo,
  readCourierBookingStatus,
  readCourierConnections,
  readCourierLocations,
  readCourierProviders,
  readCourierShipmentStatus,
  readFulfillmentResult,
  CourierShipmentStatus,
} from './courier-data';
import {
  clearCourierBookingAttemptDocument,
  courierBookingStatusDocument,
  courierConnectionsDocument,
  courierLocationsDocument,
  courierProvidersDocument,
  courierShipmentStatusDocument,
  fulfillCourierOrderDocument,
  releaseCourierBookingDocument,
} from './graphql';

const EMPTY_BOOKING_STATUS: CourierBookingStatus = {
  state: 'NONE',
  trackingCode: null,
  canClear: false,
};

export function CourierOrderBlock({ context }: { context: any }) {
  const order = context.entity;
  const { toMajorUnits } = useLocalFormat();
  const remainingDueMinorUnits = order ? getRemainingDueMinorUnits(order) : 0;

  const [providers, setProviders] = useState<CourierProviderInfo[]>([]);
  const [connections, setConnections] = useState<CourierConnectionStatus[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providersError, setProvidersError] = useState('');
  const [selectedProvider, setSelectedProvider] = useState('');
  const [selections, setSelections] = useState<Record<string, string>>({});

  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [recipientAddress, setRecipientAddress] = useState('');
  const [amountToCollect, setAmountToCollect] = useState('0');
  const [itemWeightKg, setItemWeightKg] = useState('0.5');

  const [bookingStatus, setBookingStatus] =
    useState<CourierBookingStatus>(EMPTY_BOOKING_STATUS);
  const [bookingStatusError, setBookingStatusError] = useState('');
  const [bookingStatusLoading, setBookingStatusLoading] = useState(true);
  const [courierShipmentStatus, setCourierShipmentStatus] =
    useState<CourierShipmentStatus | null>(null);
  const [courierShipmentStatusError, setCourierShipmentStatusError] =
    useState('');
  const [courierShipmentStatusLoading, setCourierShipmentStatusLoading] =
    useState(false);
  const courierShipmentStatusRequestId = useRef(0);
  const [trackingCode, setTrackingCode] = useState('');
  const [booking, setBooking] = useState(false);
  const [clearingAttempt, setClearingAttempt] = useState(false);
  const [releasingBooking, setReleasingBooking] = useState(false);
  // The order entity on the page is a snapshot. After a release, keep ignoring
  // the fulfillment we just cancelled so the booking form becomes usable
  // without a full page reload.
  const [releasedBooking, setReleasedBooking] = useState(false);

  const connectionFor = (providerCode: string) =>
    connections.find(connection => connection.providerCode === providerCode);

  useEffect(() => {
    let active = true;
    setProvidersLoading(true);
    setProvidersError('');
    void Promise.all([
      api.query(courierProvidersDocument),
      api.query(courierConnectionsDocument),
    ])
      .then(([providersResult, connectionsResult]) => {
        if (!active) {
          return;
        }
        setProviders(readCourierProviders(providersResult));
        setConnections(readCourierConnections(connectionsResult));
      })
      .catch(error => {
        if (active) {
          setProvidersError(
            error instanceof Error
              ? error.message
              : 'Could not load courier providers',
          );
        }
      })
      .finally(() => {
        if (active) {
          setProvidersLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (selectedProvider) {
      return;
    }
    const firstConfigured = providers.find(
      provider => connectionFor(provider.code)?.configured,
    );
    if (firstConfigured) {
      setSelectedProvider(firstConfigured.code);
    }
  }, [providers, connections, selectedProvider]);

  useEffect(() => {
    setSelections({});
  }, [selectedProvider]);

  const selectedProviderInfo = providers.find(
    provider => provider.code === selectedProvider,
  );
  const selectedConnection = connectionFor(selectedProvider);
  const configured = Boolean(selectedConnection?.configured);
  const locationLevels = selectedProviderInfo?.locationLevels ?? [];
  const existingFulfillment = !releasedBooking
    ? (order?.fulfillments ?? []).find(
        (fulfillment: { method: string; state: string }) =>
          fulfillment.method === selectedProviderInfo?.name &&
          fulfillment.state !== 'Cancelled',
      )
    : undefined;

  useEffect(() => {
    if (!selectedProvider || !order?.id) {
      return;
    }
    let active = true;
    setBookingStatusLoading(true);
    setBookingStatus(EMPTY_BOOKING_STATUS);
    setBookingStatusError('');
    setReleasedBooking(false);
    void api
      .query(courierBookingStatusDocument, {
        providerCode: selectedProvider,
        orderId: String(order.id),
      })
      .then(result => {
        if (active) {
          setBookingStatus(readCourierBookingStatus(result));
        }
      })
      .catch(error => {
        if (active) {
          setBookingStatusError(
            error instanceof Error
              ? error.message
              : 'Could not load courier booking status',
          );
        }
      })
      .finally(() => {
        if (active) {
          setBookingStatusLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedProvider, order?.id]);

  const refreshBookingStatus = async () => {
    const result = await api.query(courierBookingStatusDocument, {
      providerCode: selectedProvider,
      orderId: String(order?.id ?? ''),
    });
    setBookingStatus(readCourierBookingStatus(result));
    setBookingStatusError('');
  };

  const refreshCourierShipmentStatus = useCallback(async () => {
    if (!selectedProvider || !order?.id) {
      return;
    }
    const requestId = ++courierShipmentStatusRequestId.current;
    setCourierShipmentStatusLoading(true);
    setCourierShipmentStatusError('');
    try {
      const result = await api.query(courierShipmentStatusDocument, {
        providerCode: selectedProvider,
        orderId: String(order.id),
      });
      if (courierShipmentStatusRequestId.current === requestId) {
        setCourierShipmentStatus(readCourierShipmentStatus(result));
      }
    } catch (error) {
      if (courierShipmentStatusRequestId.current === requestId) {
        setCourierShipmentStatus(null);
        setCourierShipmentStatusError(
          error instanceof Error
            ? error.message
            : 'Could not load courier delivery status',
        );
      }
    } finally {
      if (courierShipmentStatusRequestId.current === requestId) {
        setCourierShipmentStatusLoading(false);
      }
    }
  }, [selectedProvider, order?.id]);

  const clearBookingAttempt = async () => {
    if (
      !window.confirm(
        `Confirm that you checked the ${selectedProviderInfo?.name ?? 'courier'} merchant panel and this order has no shipment. Clear this attempt?`,
      )
    ) {
      return;
    }
    setClearingAttempt(true);
    try {
      const result = await api.mutate(clearCourierBookingAttemptDocument, {
        providerCode: selectedProvider,
        orderId: String(order.id),
      });
      setBookingStatus(
        readCourierBookingStatus(result, 'clearCourierBookingAttempt'),
      );
      toast.success('Courier booking attempt cleared');
    } catch (error) {
      toast.error('Could not clear the courier booking attempt', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setClearingAttempt(false);
    }
  };

  const releaseBooking = async () => {
    if (!selectedProviderInfo) {
      return;
    }
    if (
      !window.confirm(
        `Only continue if ${selectedProviderInfo.name} shows this pickup as cancelled.\n\nThis cancels the Vendure shipment (items return to stock) and clears the stored booking so you can book again. It does not cancel the shipment at ${selectedProviderInfo.name}; do that in the merchant panel first.`,
      )
    ) {
      return;
    }
    setReleasingBooking(true);
    try {
      const result = await api.mutate(releaseCourierBookingDocument, {
        providerCode: selectedProvider,
        orderId: String(order.id),
      });
      setBookingStatus(
        readCourierBookingStatus(result, 'releaseCourierBooking'),
      );
      setTrackingCode('');
      setReleasedBooking(true);
      toast.success('Courier booking released; you can book this order again');
    } catch (error) {
      toast.error('Could not release the courier booking', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setReleasingBooking(false);
    }
  };

  const bookShipment = async () => {
    if (!selectedProviderInfo) {
      return;
    }
    setBooking(true);
    try {
      const result: unknown = await api.mutate(fulfillCourierOrderDocument, {
        input: {
          lines: linesToFulfill.map(
            (line: { orderLineId: string; quantity: number }) => ({
              orderLineId: line.orderLineId,
              quantity: line.quantity,
            }),
          ),
          handler: {
            code: selectedProvider,
            arguments: [
              { name: 'recipientName', value: recipientName },
              { name: 'recipientPhone', value: recipientPhone },
              { name: 'recipientAddress', value: recipientAddress },
              {
                name: 'amountToCollect',
                value: String(Number(amountToCollect)),
              },
              { name: 'itemWeightKg', value: String(Number(itemWeightKg)) },
              ...selectedProviderInfo.locationLevels.map(level => ({
                name: level.key,
                value: selections[level.key] ?? '',
              })),
            ],
          },
        },
      });
      const bookingResult = readFulfillmentResult(result);
      if (bookingResult.success === true) {
        setTrackingCode(bookingResult.trackingCode ?? '');
        setBookingStatus({
          state: 'BOOKED',
          trackingCode: bookingResult.trackingCode,
          canClear: false,
        });
        toast.success(
          bookingResult.trackingCode
            ? `${selectedProviderInfo.name} shipment booked: ${bookingResult.trackingCode}`
            : `${selectedProviderInfo.name} shipment booked`,
        );
      } else {
        toast.error(`${selectedProviderInfo.name} shipment was not booked`, {
          description: bookingResult.message,
        });
        await refreshBookingStatus().catch((statusError: unknown) =>
          setBookingStatusError(
            statusError instanceof Error
              ? statusError.message
              : 'Could not refresh courier booking status',
          ),
        );
      }
    } catch (error) {
      toast.error('Could not confirm the courier booking result', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
      await refreshBookingStatus().catch((statusError: unknown) =>
        setBookingStatusError(
          statusError instanceof Error
            ? statusError.message
            : 'Could not refresh courier booking status',
        ),
      );
    } finally {
      setBooking(false);
    }
  };

  useEffect(() => {
    const address = order?.shippingAddress;
    setRecipientName(address?.fullName ?? '');
    setRecipientPhone(address?.phoneNumber ?? '');
    setRecipientAddress(
      [
        address?.streetLine1,
        address?.streetLine2,
        address?.city,
        address?.province,
        address?.postalCode,
      ]
        .filter(Boolean)
        .join(', '),
    );
    setAmountToCollect(String(Math.round(toMajorUnits(remainingDueMinorUnits))));
  }, [order?.id, remainingDueMinorUnits, toMajorUnits]);

  const hasCourierShipment =
    bookingStatus.state === 'BOOKED' ||
    Boolean(existingFulfillment?.trackingCode);

  useEffect(() => {
    if (hasCourierShipment) {
      void refreshCourierShipmentStatus();
    } else {
      courierShipmentStatusRequestId.current += 1;
      setCourierShipmentStatus(null);
      setCourierShipmentStatusError('');
      setCourierShipmentStatusLoading(false);
    }
  }, [hasCourierShipment, refreshCourierShipmentStatus]);

  const fulfilledQuantities = new Map<string, number>();
  for (const fulfillment of order?.fulfillments ?? []) {
    if (fulfillment.state === 'Cancelled') {
      continue;
    }
    if (
      releasedBooking &&
      fulfillment.method === selectedProviderInfo?.name
    ) {
      // This is the fulfillment the release action just cancelled on the
      // server; the local order snapshot still lists it as active.
      continue;
    }
    for (const line of fulfillment.lines ?? []) {
      const lineId = String(line.orderLineId);
      fulfilledQuantities.set(
        lineId,
        (fulfilledQuantities.get(lineId) ?? 0) + line.quantity,
      );
    }
  }
  const linesToFulfill = (order?.lines ?? [])
    .map((line: { id: string; quantity: number }) => ({
      orderLineId: line.id,
      quantity: Math.max(
        0,
        line.quantity - (fulfilledQuantities.get(String(line.id)) ?? 0),
      ),
    }))
    .filter((line: { quantity: number }) => line.quantity > 0);

  const locationsReady = locationLevels.every(
    level => !level.required || Boolean(selections[level.key]),
  );
  const attemptIsClearable = bookingStatus.canClear;
  const hasAttempt =
    bookingStatus.state !== 'NONE' && bookingStatus.state !== 'CLEARED';
  const canBook =
    configured &&
    !providersLoading &&
    !bookingStatusLoading &&
    !bookingStatusError &&
    !providersError &&
    !existingFulfillment &&
    !hasAttempt &&
    !trackingCode &&
    locationsReady &&
    /^\d+$/.test(amountToCollect) &&
    Number.isSafeInteger(Number(amountToCollect)) &&
    Number(amountToCollect) >= 0 &&
    Number.isFinite(Number(itemWeightKg)) &&
    Number(itemWeightKg) >= 0.5 &&
    Number(itemWeightKg) <= 10 &&
    !!recipientName.trim() &&
    !!recipientPhone.trim() &&
    !!recipientAddress.trim() &&
    linesToFulfill.length > 0 &&
    !booking;

  const configuredProviders = providers.filter(
    provider => connectionFor(provider.code)?.configured,
  );

  const releaseControl = bookingStatus.state === 'BOOKED' ? (
    <div className="space-y-2 border-t pt-3">
      {courierShipmentStatus &&
        /cancel/i.test(courierShipmentStatus.status) && (
          <p className="text-destructive text-sm">
            {selectedProviderInfo?.name ?? 'The courier'} reports this pickup as
            cancelled.
          </p>
        )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={releasingBooking}
        onClick={() => void releaseBooking()}
      >
        {releasingBooking
          ? 'Releasing…'
          : 'Release booking and allow re-booking'}
      </Button>
      <p className="text-muted-foreground text-xs">
        Only use this after cancelling the pickup in the courier merchant panel.
        Releasing cancels the Vendure shipment, returns the items to stock, and
        lets you book a new shipment.
      </p>
    </div>
  ) : null;

  const changeLocation = (key: string, value: string) => {
    setSelections(current => {
      const next = { ...current, [key]: value };
      for (const descendant of descendantKeys(locationLevels, key)) {
        delete next[descendant];
      }
      return next;
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Courier booking</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {providersLoading ? (
          <p className="text-muted-foreground text-sm">Loading couriers…</p>
        ) : providersError ? (
          <p className="text-destructive text-sm">{providersError}</p>
        ) : configuredProviders.length === 0 ? (
          <p className="text-sm">
            No courier is connected for this channel. Add one in{' '}
            <strong>Settings → Courier Services</strong>.
          </p>
        ) : (
          <>
            <label className="block space-y-1 text-sm">
              Courier
              <select
                className="border-input bg-background w-full rounded-md border px-3 py-2"
                value={selectedProvider}
                onChange={event => {
                  setSelectedProvider(event.target.value);
                  setTrackingCode('');
                }}
              >
                {configuredProviders.map(provider => {
                  const storeName = connectionFor(
                    provider.code,
                  )?.metadata.find(entry => entry.key === 'storeName')?.value;
                  return (
                    <option key={provider.code} value={provider.code}>
                      {provider.name}
                      {storeName ? ` — ${storeName}` : ''}
                    </option>
                  );
                })}
              </select>
            </label>

            {existingFulfillment ? (
              <div className="space-y-3 text-sm">
                <p>Vendure shipment: {existingFulfillment.state}</p>
                {existingFulfillment.trackingCode && (
                  <p>Tracking: {existingFulfillment.trackingCode}</p>
                )}
                {releaseControl}
              </div>
            ) : bookingStatus.state === 'BOOKED' ? (
              <div className="space-y-3 text-sm">
                <p>Courier booking recorded.</p>
                {bookingStatus.trackingCode && (
                  <p>Tracking: {bookingStatus.trackingCode}</p>
                )}
                {releaseControl}
              </div>
            ) : bookingStatus.state === 'PENDING' ||
              bookingStatus.state === 'UNKNOWN' ? (
              <div className="space-y-3 text-sm">
                <p className="text-destructive">
                  The courier request may have created a shipment. Check the
                  merchant panel before clearing this attempt or trying again.
                </p>
                {attemptIsClearable && (
                  <Button
                    variant="outline"
                    disabled={clearingAttempt}
                    onClick={() => void clearBookingAttempt()}
                  >
                    {clearingAttempt
                      ? 'Clearing…'
                      : 'I confirmed no shipment exists'}
                  </Button>
                )}
              </div>
            ) : trackingCode ? (
              <p className="text-sm">Tracking: {trackingCode}</p>
            ) : !configured ? (
              <p className="text-sm">
                Configure {selectedProviderInfo?.name ?? 'this courier'} for
                this channel first.
              </p>
            ) : (
              <>
                <label className="block space-y-1 text-sm">
                  Recipient name
                  <input
                    className="border-input bg-background w-full rounded-md border px-3 py-2"
                    value={recipientName}
                    onChange={event => setRecipientName(event.target.value)}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  Phone
                  <input
                    className="border-input bg-background w-full rounded-md border px-3 py-2"
                    value={recipientPhone}
                    onChange={event => setRecipientPhone(event.target.value)}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  Delivery address
                  <textarea
                    className="border-input bg-background w-full rounded-md border px-3 py-2"
                    rows={3}
                    value={recipientAddress}
                    onChange={event => setRecipientAddress(event.target.value)}
                  />
                </label>
                {locationLevels.map(level => (
                  <LocationSelect
                    key={level.key}
                    providerCode={selectedProvider}
                    level={level}
                    parentId={
                      level.parent ? selections[level.parent] : undefined
                    }
                    value={selections[level.key] ?? ''}
                    onChange={value => changeLocation(level.key, value)}
                  />
                ))}
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1 text-sm">
                    COD amount{order?.currencyCode ? ` (${order.currencyCode})` : ''}
                    <input
                      className="border-input bg-background w-full rounded-md border px-3 py-2"
                      type="number"
                      min={0}
                      step={1}
                      value={amountToCollect}
                      onChange={event =>
                        setAmountToCollect(event.target.value)
                      }
                    />
                  </label>
                  <label className="space-y-1 text-sm">
                    Parcel weight (kg)
                    <input
                      className="border-input bg-background w-full rounded-md border px-3 py-2"
                      type="number"
                      min={0.5}
                      max={10}
                      step={0.1}
                      value={itemWeightKg}
                      onChange={event => setItemWeightKg(event.target.value)}
                    />
                  </label>
                </div>
                {!!bookingStatusError && (
                  <p className="text-destructive text-sm">
                    {bookingStatusError}
                  </p>
                )}
                <Button
                  disabled={!canBook}
                  onClick={() => void bookShipment()}
                >
                  {booking
                    ? 'Booking…'
                    : `Book ${selectedProviderInfo?.name ?? 'courier'} shipment`}
                </Button>
                <p className="text-muted-foreground text-xs">
                  Check the COD amount and destination before booking. If the
                  courier accepts a request but the connection times out, verify
                  it in their merchant panel before retrying.
                </p>
              </>
            )}
            {hasCourierShipment && (
              <div className="space-y-2 border-t pt-3 text-sm">
                <p>
                  {selectedProviderInfo?.name ?? 'Courier'} delivery status:{' '}
                  {courierShipmentStatusLoading
                    ? 'Checking…'
                    : courierShipmentStatus?.status ?? 'Unavailable'}
                </p>
                {courierShipmentStatus?.updatedAt && (
                  <p className="text-muted-foreground text-xs">
                    Updated: {courierShipmentStatus.updatedAt}
                  </p>
                )}
                {!!courierShipmentStatusError && (
                  <p className="text-destructive text-xs">
                    {courierShipmentStatusError}
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={courierShipmentStatusLoading}
                  onClick={() => void refreshCourierShipmentStatus()}
                >
                  {courierShipmentStatusLoading
                    ? 'Refreshing…'
                    : 'Refresh delivery status'}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface LocationSelectProps {
  providerCode: string;
  level: CourierLocationLevel;
  parentId?: string;
  value: string;
  onChange: (value: string) => void;
}

function LocationSelect({
  providerCode,
  level,
  parentId,
  value,
  onChange,
}: LocationSelectProps) {
  const [options, setOptions] = useState<CourierLocationOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (level.parent && !parentId) {
      setOptions([]);
      return;
    }
    let active = true;
    setLoading(true);
    setError('');
    void api
      .query(courierLocationsDocument, {
        providerCode,
        level: level.key,
        parentId: parentId ?? null,
      })
      .then(result => {
        if (active) {
          setOptions(readCourierLocations(result));
        }
      })
      .catch(queryError => {
        if (active) {
          setOptions([]);
          setError(
            queryError instanceof Error
              ? queryError.message
              : `Could not load ${level.label}`,
          );
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [providerCode, level.key, level.parent, level.label, parentId]);

  const disabled = Boolean(level.parent && !parentId) || loading;

  return (
    <label className="block space-y-1 text-sm">
      {level.label}
      {level.required && <span className="text-destructive"> *</span>}
      <select
        className="border-input bg-background w-full rounded-md border px-3 py-2"
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      >
        <option value="">
          {level.parent && !parentId
            ? 'Select the parent location first'
            : `Select ${level.label.toLowerCase()}`}
        </option>
        {options.map(option => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
      {loading && (
        <span className="text-muted-foreground block text-xs">Loading…</span>
      )}
      {!!error && <span className="text-destructive block text-xs">{error}</span>}
    </label>
  );
}

function descendantKeys(
  levels: CourierLocationLevel[],
  key: string,
): string[] {
  const descendants: string[] = [];
  const stack = [key];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const level of levels) {
      if (level.parent === current) {
        descendants.push(level.key);
        stack.push(level.key);
      }
    }
  }
  return descendants;
}
