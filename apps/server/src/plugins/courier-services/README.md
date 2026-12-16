# Courier Services plugin

Provider-agnostic courier connections plus staff-triggered, post-purchase fulfillment handlers.
The plugin does not change delivery-area pricing or customer checkout. A successful booking is
saved as a normal Vendure fulfillment with the courier's tracking code.

Pathao is the only registered provider today. RedX and Steadfast are added by implementing the
`CourierProvider` contract and registering the provider; the service, Admin API, dashboard list,
credential form and fulfillment handler are shared.

## Architecture

- `providers/courier-provider.ts` — the contract every courier implements: credential fields,
  location levels, credential validation, location lookup, booking validation and booking.
- `providers/index.ts` — the single registry (`courierProviders`). Add new providers here.
- `providers/pathao/pathao.provider.ts` — Pathao auth, location endpoints, booking payload and
  shipment-status endpoint. This is the only Pathao-specific file.
- `services/courier.service.ts` — channel-scoped credential storage, encryption, booking-attempt
  locking, location proxying and generic fulfillment creation.
- `entities/courier-credentials.entity.ts` / `entities/courier-booking-attempt.entity.ts` —
  shared storage keyed by `providerCode`.
- `handlers/courier-fulfillment-handler.ts` — creates one Vendure fulfillment handler per
  registered provider, using the provider's location levels as handler arguments.
- `dashboard/` — courier list, data-driven credential form and generic order-detail booking block.

To add a courier later:

1. Implement `CourierProvider` (copy `PathaoProvider` as a template).
2. Append it to `courierProviders` in `providers/index.ts`.
3. Restart the server and dashboard.

No schema, entity, service or dashboard changes are required.

## Setup

1. From `apps/server`, run `bunx vendure migrate` to apply
   `MigrateCourierProviderTables1780100000000`. This migration creates the generic
   `courier_credentials` / `courier_booking_attempt` tables, copies existing Pathao rows from the
   old `pathao_*` tables, and drops the old tables. Development synchronization is not a
   production migration strategy.
2. Set `COURIER_CREDENTIALS_ENCRYPTION_KEY` in the server environment to a unique 64-character
   hexadecimal key (32 random bytes; generate one with `openssl rand -hex 32`). Keep it outside
   source control and back it up separately from the database; encrypted credentials cannot be
   recovered without it.
3. Optionally set `PATHAO_API_URL` to the production Pathao endpoint. It defaults to
   `https://courier-api-sandbox.pathao.com`.
4. Restart the server and dashboard so Vendure and the dashboard discover the plugin.
5. In Admin, choose the target channel, open **Settings → Courier Services**, click **Add courier**,
   choose a provider and save its credentials. The list shows whether the current channel is
   connected and the provider's non-secret metadata, including its store name. **Delete** removes
   that channel's stored credentials; already-booked shipments are not affected.
6. Grant staff `UpdateOrder` to show the order-detail booking control. Grant
   `ReadCourierSettings` to view the courier list and `UpdateCourierSettings` to change or remove
   credentials.

Credentials are encrypted with AES-256-GCM before database storage. Rows are scoped to the current
Vendure channel and provider. Secrets are never returned by the Admin API.

## Booking

On a placed order, staff choose a connected courier, select that courier's location levels, and
confirm the recipient details. Pathao's COD amount is prefilled from the order's remaining balance
after settled payments and refunds, converted to whole BDT, and remains editable; verify it before
booking. Staff also enter parcel weight. Courier operations are external and cannot be rolled back
by a database transaction. The plugin reserves one booking attempt per channel, provider and order
before calling the courier, so concurrent submissions cannot create a second booking. If the
result is uncertain, the booking control blocks retries; check the courier merchant panel and use
**I confirmed no shipment exists** only after verifying that no shipment was created.

When a tracked booking is open in the order detail page, the dashboard fetches the provider's
current delivery status and offers a manual refresh. This external status is displayed separately
from Vendure's fulfillment state and does not change or cancel the Vendure fulfillment.

If the courier cancels the shipment in their merchant panel (for example a Pathao pickup cancelled
after a wrong COD amount), the booking stays locked until it is released. After confirming the
cancellation in the courier panel, use **Release booking and allow re-booking** in the order block.
That action cancels the active `Pending` Vendure fulfillment through the fulfillment state machine
(so stock and order state stay consistent), clears the local booking attempt, and reopens the
booking form so a corrected shipment can be booked. It does not cancel anything at the courier;
the courier panel remains the source of truth. Fulfillments already marked `Shipped` or `Delivered`
in Vendure must be resolved through the normal fulfillment controls first.

Verify each courier's API configuration with a non-production merchant account before relying on
bookings in production. Provider bookings cannot be rolled back by Vendure.
