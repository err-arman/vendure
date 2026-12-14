# Dynamic Delivery Area Management — Implementation Plan

**Status:** Draft for review  
**Target:** Vendure `3.7.1` backend + existing Next.js storefront  
**Scope:** Design and implementation plan only. No source, migration, dependency, environment, or configuration changes are made by this document.  
**Author:** Engineering  
**Last updated:** 2026-12-07

---

## 0. Version and API grounding

Everything below is grounded in the packages actually installed in this repository, not in generic Vendure examples.

| Concern | Verified source |
|---|---|
| Vendure version | `apps/server/package.json` → `@vendure/core@3.7.1`, `@vendure/dashboard@3.7.1`, `@vendure/common@3.7.1` |
| Shipping calculator contract | `apps/server/node_modules/@vendure/core/dist/config/shipping-method/shipping-calculator.d.ts` |
| Shipping eligibility checker contract | `apps/server/node_modules/@vendure/core/dist/config/shipping-method/shipping-eligibility-checker.d.ts` |
| Shipping method entity (channel-aware + soft-deletable) | `.../dist/entity/shipping-method/shipping-method.entity.js` |
| Shipping method service channel scoping | `.../dist/service/services/shipping-method.service.js` (`findAll`, `create`, `getActiveShippingMethods`) |
| Order totals and shipping lines | `.../dist/entity/order/order.entity.d.ts`, `.../dist/entity/shipping-line/shipping-line.entity.js` |
| Order state rules | `.../dist/config/order/default-order-process.js` (`arrangingPaymentRequiresShipping`) |
| Order placement event | `.../dist/event-bus/events/order-placed-event.d.ts`, `.../dist/config/order/default-order-process.js` |
| Public custom-field write surface | `.../dist/api/resolvers/shop/shop-order.resolver.js` (`setOrderCustomFields`) |
| Auto-generated `ErrorCode` enum | `.../dist/api/config/generate-error-code-enum.js` |
| Auto-generated list options | `.../dist/api/config/generate-list-options.js` |
| Dashboard extension API | `node_modules/@vendure/dashboard/src/lib/framework/extension-api/*` |
| Dashboard list/detail page API | `.../src/lib/framework/page/list-page.tsx`, `detail-page.tsx`, `use-detail-page.ts` |
| Dashboard plugin metadata | `.../dist/plugin/vendure-plugin.d.ts` (`DashboardExtension = string | { location: string }`) |
| Current backend config | `apps/server/src/vendure-config.ts` |
| Current dashboard build wiring | `apps/server/vite.config.mts`, `apps/server/tsconfig.dashboard.json` |
| Current plugin style | `apps/server/src/plugins/storefront-revalidate.plugin.ts` |
| Current checkout implementation | `apps/storefront/src/app/[locale]/checkout/**`, `apps/storefront/src/lib/vendure/{queries,mutations,api}.ts` |

### 0.1 Assumptions

1. The project remains on Vendure `3.7.1` for this work.
2. The project uses Vendure's native `Channel` model for tenancy. There is no Seller/multi-vendor requirement in this plan.
3. The storefront is a single Vendure channel today (`__default_channel__`), but the backend design must stay channel-safe.
4. Delivery-area management is an admin-facing feature; no courier integration, booking, tracking, or rate API is in scope.
5. The delivery charge is a merchant-defined flat fee per area, not a courier quote.
6. The existing checkout step order (`contact → shipping address → delivery → payment → review`) is preserved; only the delivery step changes.

---

## 1. Overview

### 1.1 Problem

The storefront currently asks the customer to choose a Vendure `ShippingMethod` from `eligibleShippingMethods`. That model assumes the merchant configures a small, fixed set of shipping methods. It does not support the actual business need:

- The merchant wants to define their own delivery areas (no predefined city/zone/district list).
- Each area has its own customer-facing delivery charge.
- The customer selects exactly one area at checkout and enters a separate full address.
- The charge must be calculated and validated on the server, never trusted from the browser.
- Disabled or archived areas must disappear from new checkouts.
- Historical orders must keep the area name and charge that were in effect when the order was placed, even after the area is renamed, repriced, disabled, or archived.

### 1.2 Goal

Add a provider-independent **Dynamic Delivery Area** capability to the Vendure backend and the Next.js storefront:

1. A merchant can manage delivery areas under **Settings → Delivery Areas** (placed next to **Shipping Methods** in the dashboard's Settings section).
2. Each area has a name, optional description, a delivery charge, an enabled flag, and ordering.
3. The storefront lists only active areas for the current channel, lets the customer pick one, and shows the configured charge.
4. The backend validates the selection and applies the charge through Vendure's native shipping pipeline.
5. Orders store an immutable snapshot of the area name and charge.
6. Area management is fully channel-scoped using Vendure's existing `ChannelAware` model.

### 1.3 Success criteria

| # | Criterion | How it is proven |
|---|---|---|
| S1 | Merchant can create, edit, reorder, enable/disable, and archive areas | Admin UI walkthrough + Admin API tests |
| S2 | Only active, non-archived areas appear in new checkouts | Shop query test with disabled/archived fixtures |
| S3 | Customer cannot submit a price | Mutation input accepts only `deliveryAreaId`; server computes price |
| S4 | Order total includes exactly the configured area charge | Integration test comparing `order.shippingWithTax` to area price |
| S5 | Historical order keeps original name and charge after rename/disable/archive | Snapshot test after mutating the area |
| S6 | Cross-channel area IDs are rejected | Two-channel integration test |
| S7 | Checkout cannot reach payment without a delivery area | Default order process + mutation validation test |
| S8 | No courier provider, city, zone, or area selection appears at checkout | Storefront review |

### 1.4 Non-goals

- Courier provider integrations, label booking, tracking, or live rate APIs.
- Automatic zone detection from addresses or geocoding.
- Distance-based, weight-based, or basket-value-based pricing (possible later, see §8.10).
- Multi-currency delivery pricing (called out as a risk and a Phase 2 extension in §8.4 and §15).
- Replacing Vendure's Shipping Methods admin page. The delivery method is a hidden implementation detail; the merchant-facing concept is the Delivery Area.
- Modifying the existing checkout address form, payment flow, or order state machine beyond the delivery step and the delivery method provisioning.

### 1.5 Glossary

| Term | Meaning |
|---|---|
| **Delivery Area** | A merchant-defined, channel-scoped region with a name and a customer-facing charge. |
| **Delivery charge** | The flat fee the customer pays for delivery to the selected area. Independent of courier cost. |
| **Delivery shipping method** | The single Vendure `ShippingMethod` per channel whose checker/calculator implement the area logic. Not shown to the merchant as a shipping method. |
| **Order delivery snapshot** | The `OrderDelivery` row that records the area name and charge for a specific order. |
| **Active area** | `enabled = true` and `deletedAt IS NULL` and assigned to the current channel. |
| **Archive** | Soft delete (`deletedAt` set). The area disappears from checkout but historical snapshots remain valid. |

---

## 2. Existing architecture

### 2.1 Repository and runtime

- Bun workspace with `apps/server` (Vendure) and `apps/storefront` (Next.js).
- Root scripts run both with `concurrently`; the server uses the Vendure CLI (`vendure dev all`, `vendure build all`).
- The backend is a single Vendure instance with one custom plugin today: `StorefrontRevalidatePlugin`.
- PostgreSQL via `pg`; `dbConnectionOptions.synchronize: true`; a `migrations` path is configured but the directory does not exist yet.
- No test framework is installed under `apps/`. There is no `@vendure/testing` dependency.

### 2.2 Backend configuration (`apps/server/src/vendure-config.ts`)

Relevant facts:

- `authOptions.customPermissions` is **not** set. The plugin will need to append its CRUD permissions.
- `customFields` is `{}`. The plan avoids public order custom fields for the snapshot (see §10.2), so this stays empty unless a future admin convenience field is added.
- `paymentOptions.paymentMethodHandlers: [dummyPaymentHandler]`.
- `dbConnectionOptions.synchronize: true`.
- Plugins registered: `GraphiqlPlugin`, `AssetServerPlugin`, `DefaultSchedulerPlugin`, `DefaultJobQueuePlugin`, `DefaultSearchPlugin`, `EmailPlugin`, `DashboardPlugin`, `StorefrontRevalidatePlugin`.
- `DashboardPlugin.init({ route: 'dashboard', appDir: ... })` serves the built dashboard. In dev it uses `path.join(__dirname, '../dist/dashboard')` (i.e. `apps/server/dist/dashboard`); in production `__dirname` is the compiled `dist` directory, so `path.join(__dirname, 'dashboard')` also resolves to `apps/server/dist/dashboard`. Both point at the Vite build output.

### 2.3 Plugin conventions

The only custom plugin uses:

```ts
@VendurePlugin({
  imports: [PluginCommonModule],
})
export class StorefrontRevalidatePlugin implements OnApplicationBootstrap { ... }
```

It subscribes to `ProductEvent`, `CollectionEvent`, and `ProductVariantEvent` and POSTs tag invalidations to the storefront. The new plugin should follow the same shape: `PluginCommonModule`, a Nest module, services as providers, and event subscriptions in `onApplicationBootstrap`.

### 2.4 Dashboard build wiring

- `apps/server/vite.config.mts` uses `vendureDashboardPlugin` with `vendureConfigPath`, `api`, and `gqlOutputPath: './src/gql'`.
- The plugin scans the Vendure config for plugins that declare a `dashboard` extension, and introspects the Admin API schema (including plugin API extensions and custom fields).
- `apps/server/tsconfig.dashboard.json` includes `src/plugins/**/dashboard/*`, `src/gql/**/*.ts`, and aliases:
  - `@/gql` → `src/gql/graphql.ts`
  - `@/vdb/*` → `node_modules/@vendure/dashboard/src/lib/*`
- The dashboard documents therefore import `graphql` from `@/gql` and dashboard components from `@/vdb/...` or from `@vendure/dashboard`.

### 2.5 Storefront checkout today

Files and behavior:

| File | Current behavior |
|---|---|
| `checkout/page.tsx` | Fetches active order, customer addresses, countries, `eligibleShippingMethods`, and eligible payment methods in parallel. Passes `shippingMethods` into `CheckoutProvider`. |
| `checkout/checkout-provider.tsx` | Holds `order`, `addresses`, `countries`, `shippingMethods`, `paymentMethods`, `isGuest`. |
| `checkout/checkout-flow.tsx` | Steps: `contact → shipping → delivery → payment → review`. Marks delivery complete when `order.shippingLines.length > 0`. |
| `checkout/steps/delivery-step.tsx` | Renders a radio list of `shippingMethods` and calls `setShippingMethod(id)` on continue. |
| `checkout/steps/review-step.tsx` | Shows `order.shippingLines[0].shippingMethod.name` and `priceWithTax`. |
| `checkout/order-summary.tsx` | Shows `order.shippingWithTax`. |
| `checkout/actions.ts` | Server actions: set shipping address, set billing address, set shipping method, transition to `ArrangingPayment`, add payment, place order. |
| `lib/vendure/queries.ts` | `GetActiveOrderQuery`, `GetActiveOrderForCheckoutQuery`, `GetEligibleShippingMethodsQuery`, etc. |
| `lib/vendure/mutations.ts` | `SetOrderShippingMethodMutation`, `SetOrderShippingAddressMutation`, `AddPaymentToOrderMutation`, etc. |
| `lib/vendure/api.ts` | `query`/`mutate` helpers. They throw on GraphQL errors and return `data`. Mutations are called with `{ useAuthToken: true }`. |

Current delivery step is a direct `ShippingMethod` chooser. It must be replaced by a Delivery Area chooser.

### 2.6 Current shipping behavior in Vendure 3.7.1

Verified behaviors that shape the design:

1. `ShippingCalculator.calculate(ctx, order, args, method)` returns `{ price, priceIncludesTax, taxRate, metadata? } | undefined`. Returning `undefined` makes the method ineligible.
2. `ShippingEligibilityChecker.check(ctx, order, args, method)` is async. `shouldRunCheck` can cache based on order data.
3. `ShippingMethod` is `ChannelAware` and `SoftDeletable`. `ShippingMethodService.findAll` filters by `ctx.channelId` and `deletedAt: IsNull()`. `create` assigns the new method to the current channel.
4. `OrderService.setShippingMethod` only works when the order is in `AddingItems` (or `Draft`); it calls `applyPriceAdjustments`, which re-runs the method's checker and calculator and rewrites `ShippingLine.listPrice`, `listPriceIncludesTax`, and `taxLines`.
5. `applyPriceAdjustments` re-tests the current shipping method. If it is no longer eligible, the line is removed (or replaced by the cheapest eligible method). This is the mechanism that removes a disabled area from an in-flight cart.
6. The default order process blocks `ArrangingPayment` when `order.shippingLines` is empty (`arrangingPaymentRequiresShipping` defaults to `true`).
7. `Order.totalWithTax = subTotalWithTax + shippingWithTax`. Order-level surcharges are folded into `subTotal`, so a `Surcharge` is the wrong representation for a delivery charge.
8. `OrderPlacedEvent` is published from `default-order-process.ts` `onTransitionEnd` when the order is marked as placed.
9. The Shop API exposes `setOrderCustomFields(input: UpdateOrderInput!)`, and `UpdateOrderInput` is extended with a writable `customFields` input for public custom fields. Public order custom fields can be overwritten by the customer. A snapshot must not live only in public order custom fields.
10. `ErrorCode` enum values are generated from the names of all types implementing `ErrorResult`, including plugin types (`DeliveryAreaNotFoundError` → `DELIVERY_AREA_NOT_FOUND_ERROR`). No manual enum extension is required.

### 2.7 What is missing

- No `DeliveryArea` entity, service, API, permissions, or dashboard page.
- No delivery-area-aware shipping checker or calculator.
- No checkout query or mutation for delivery areas.
- No order snapshot for the selected area.
- No tests for shipping or checkout.
- No production migration workflow (`synchronize: true`).

---

## 3. Proposed architecture

### 3.1 High-level components

```
┌──────────────────────────────────────────────────────────────────────┐
│ Vendure Admin (Dashboard)                                            │
│  Settings → Delivery Areas                                           │
│  - ListPage: search, filter, enable toggle, archive                  │
│  - Detail page: create/edit name, description, charge, sort order    │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Admin API (CRUD)
┌───────────────────────────────▼──────────────────────────────────────┐
│ ShippingPlugin (new)                                                 │
│  DeliveryAreaService                                                 │
│   - channel-scoped CRUD, soft delete, validation                     │
│   - ensureDeliveryShippingMethod()                                   │
│  DeliveryArea entity + translations                                  │
│  OrderDelivery snapshot entity                                       │
│  deliveryAreaEligibilityChecker  (ShippingEligibilityChecker)        │
│  deliveryAreaCalculator          (ShippingCalculator)                │
│  DeliveryAreaEvent                                                   │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Shop API
┌───────────────────────────────▼──────────────────────────────────────┐
│ Next.js storefront checkout                                          │
│  activeDeliveryAreas query → radio list                              │
│  setOrderDeliveryArea mutation → server validates + applies charge   │
│  order.deliveryArea snapshot → review/confirmation/history           │
└──────────────────────────────────────────────────────────────────────┘
```

### 3.2 Data flow

#### A. Admin creates or edits an area

```
Dashboard form
  → createDeliveryArea / updateDeliveryArea (Admin API)
  → DeliveryAreaService validates input
  → TranslatableSaver writes DeliveryArea + translations
  → ChannelService.assignToCurrentChannel (on create)
  → DeliveryAreaEvent published
  → Dashboard list/detail refetch
```

#### B. Customer selects an area

```
Checkout page
  → activeDeliveryAreas (Shop API, channel-scoped, enabled only)
  → customer picks area
  → setOrderDeliveryArea({ deliveryAreaId }) (Shop API)
  → validate active order, order state, area is active in this channel
  → upsert OrderDelivery snapshot (area id + name + charge)
  → find the channel's delivery ShippingMethod
  → OrderService.setShippingMethod(orderId, [deliveryMethodId])
      → checker sees snapshot + active area → true
      → calculator reads area price → { price, priceIncludesTax, taxRate }
      → OrderCalculator writes ShippingLine
  → return updated Order with deliveryArea snapshot
  → storefront refreshes; order.shippingWithTax now equals the area charge
```

#### C. Order is placed

```
Customer pays
  → order transitions to PaymentAuthorized / PaymentSettled
  → OrderPlacedEvent
  → DeliveryAreaSnapshotSubscriber freezes OrderDelivery
      (copies final ShippingLine listPrice / priceWithTax / taxRate)
  → historical display uses the frozen snapshot forever
```

### 3.3 Why this shape

| Decision | Why |
|---|---|
| Use a real `ShippingMethod` + custom checker + custom calculator | The delivery charge must appear in `order.shippingWithTax`, participate in tax/total calculations, and block payment when missing. This is exactly what shipping lines are for. |
| Do not use `Surcharge` | Surcharges are folded into `subTotal`, not `shipping`. The customer would see delivery inside the item subtotal. |
| Do not use only public `Order.customFields` | `setOrderCustomFields` is a public Shop mutation and accepts arbitrary `customFields` JSON. A customer could overwrite the snapshot. |
| Use a dedicated `OrderDelivery` entity | It is not reachable from the Shop API for writes, survives area rename/disable/archive, and can store the charge independently of the live area. |
| Soft delete areas | Preserves the snapshot FK and allows historical display without a null area. Hard delete is unnecessary and risky. |
| One hidden delivery `ShippingMethod` per channel | Vendure's shipping pipeline is channel-scoped. One method keeps the storefront simple and prevents other shipping methods from competing at checkout. |
| `DeliveryArea` is `ChannelAware` | Reuses Vendure's tenancy model instead of inventing a new one. |
| Custom `DeliveryArea` CRUD permissions | Vendure's `CrudPermissionDefinition` gives `Create/Read/Update/DeleteDeliveryArea` and integrates with roles. |

### 3.4 Plugin file layout

Create a new plugin at `apps/server/src/plugins/delivery-area/`:

```
apps/server/src/plugins/delivery-area/
├── delivery-area.plugin.ts
├── constants.ts
├── permissions.ts
├── entities/
│   ├── delivery-area.entity.ts
│   ├── delivery-area-translation.entity.ts
│   └── order-delivery.entity.ts
├── services/
│   └── delivery-area.service.ts
├── config/
│   ├── delivery-area-eligibility-checker.ts
│   └── delivery-area-calculator.ts
├── events/
│   └── delivery-area.event.ts
├── subscribers/
│   └── order-delivery-snapshot.subscriber.ts
├── api/
│   ├── admin/
│   │   ├── delivery-area-admin.resolver.ts
│   │   └── delivery-area-admin.schema.graphql
│   └── shop/
│       ├── delivery-area-shop.resolver.ts
│       ├── delivery-area-shop.schema.graphql
│       └── order-delivery-entity.resolver.ts
├── dashboard/
│   ├── index.tsx
│   ├── graphql.ts
│   ├── delivery-areas-list.tsx
│   ├── delivery-area-detail.tsx
│   └── order-delivery-block.tsx
└── setup/
    └── ensure-delivery-shipping-method.ts
```

The `dashboard` folder matches `tsconfig.dashboard.json`'s include pattern `src/plugins/**/dashboard/*`.

### 3.5 Plugin registration and configuration

```ts
// delivery-area.plugin.ts
import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { DeliveryArea } from './entities/delivery-area.entity';
import { DeliveryAreaTranslation } from './entities/delivery-area-translation.entity';
import { OrderDelivery } from './entities/order-delivery.entity';
import { DeliveryAreaService } from './services/delivery-area.service';
import { OrderDeliverySnapshotSubscriber } from './subscribers/order-delivery-snapshot.subscriber';
import { deliveryAreaEligibilityChecker } from './config/delivery-area-eligibility-checker';
import { deliveryAreaCalculator } from './config/delivery-area-calculator';
import { deliveryAreaPermission } from './permissions';
import { DeliveryAreaAdminResolver } from './api/admin/delivery-area-admin.resolver';
import { DeliveryAreaShopResolver } from './api/shop/delivery-area-shop.resolver';
import { OrderDeliveryEntityResolver } from './api/shop/order-delivery-entity.resolver';
import adminSchema from './api/admin/delivery-area-admin.schema.graphql';
import shopSchema from './api/shop/delivery-area-shop.schema.graphql';

@VendurePlugin({
  imports: [PluginCommonModule],
  entities: [DeliveryArea, DeliveryAreaTranslation, OrderDelivery],
  providers: [DeliveryAreaService, OrderDeliverySnapshotSubscriber],
  exports: [DeliveryAreaService],
  adminApiExtensions: {
    schema: adminSchema,
    resolvers: [DeliveryAreaAdminResolver, OrderDeliveryEntityResolver],
  },
  shopApiExtensions: {
    schema: shopSchema,
    resolvers: [DeliveryAreaShopResolver, OrderDeliveryEntityResolver],
  },
  configuration: config => {
    config.shippingOptions.shippingEligibilityCheckers = [
      ...(config.shippingOptions.shippingEligibilityCheckers ?? []),
      deliveryAreaEligibilityChecker,
    ];
    config.shippingOptions.shippingCalculators = [
      ...(config.shippingOptions.shippingCalculators ?? []),
      deliveryAreaCalculator,
    ];
    config.authOptions.customPermissions = [
      ...(config.authOptions.customPermissions ?? []),
      deliveryAreaPermission,
    ];
    return config;
  },
  compatibility: '^3.7.1',
  dashboard: './dashboard/index.tsx',
})
export class DeliveryAreaPlugin {}
```

Register it in `apps/server/src/vendure-config.ts`:

```ts
import { DeliveryAreaPlugin } from './plugins/delivery-area/delivery-area.plugin';
// ...
plugins: [
  // ...
  DeliveryAreaPlugin,
],
```

The GraphQL `.graphql` files need an import strategy. The Vendure CLI/Vite setup supports `?raw` imports or the standard `graphql-tag` loader depending on the project. If the project does not already have a `.graphql` loader, use `gql` template strings from `graphql-tag` in `.ts` files instead. This is a build-wiring detail, not a design change; verify against `apps/server`'s tsconfig and Vite config before implementing.

### 3.6 Provisioning the delivery shipping method

The delivery `ShippingMethod` is infrastructure, not merchant data. It must exist once per channel.

Recommended approach: **explicit, idempotent setup**, not runtime auto-creation.

- Add `DeliveryAreaService.ensureDeliveryShippingMethod(ctx)`.
- It looks up a method with `code = 'delivery-area-shipping'` in `ctx.channelId`.
- If missing, it creates it with:
  - `checker: { code: 'delivery-area-eligibility-checker', arguments: [] }`
  - `calculator: { code: 'delivery-area-calculator', arguments: [] }`
  - `fulfillmentHandler: 'manual-fulfillment'`
  - `translations: [{ languageCode: channel.defaultLanguageCode, name: 'Delivery', description: 'Delivery to your selected area' }]`
- Call it from:
  1. A one-time setup script (`apps/server/src/plugins/delivery-area/setup/ensure-delivery-shipping-method.ts`), run via `ts-node` or the Vendure CLI.
  2. The first successful `createDeliveryArea` admin mutation, as a convenience.
  3. Optionally, a dashboard "Repair delivery method" action on the list page.

Do **not** create it inside `setOrderDeliveryArea`. If it is missing at checkout, return a configuration error and log it; creating configuration data inside a customer mutation is surprising and can race.

Why not auto-create in `onApplicationBootstrap`:

- `vendure dev all` runs server and worker as separate processes. Both would run the bootstrap hook, and `ShippingMethod.code` is not unique in Vendure's schema, so a naive check-then-create can produce duplicate methods.
- An explicit setup step is idempotent, observable, and safe for multi-instance deployments.

If the project later runs multiple server instances, wrap `ensureDeliveryShippingMethod` in a Postgres advisory lock (`pg_advisory_xact_lock`) or a unique partial index on a dedicated column. Until then, a single setup invocation is sufficient.

### 3.7 Decision log

| # | Decision | Alternatives rejected |
|---|---|---|
| D1 | Real `ShippingMethod` per channel with custom checker/calculator | Surcharge, order custom fields, manual total mutation |
| D2 | Dedicated `OrderDelivery` snapshot entity | Public `Order.customFields`, copying name into `ShippingLine.customFields` |
| D3 | Soft delete areas | Hard delete, `enabled=false` only |
| D4 | `DeliveryArea` is `ChannelAware` | A new `merchantId` tenancy column |
| D5 | Shop mutation takes only `deliveryAreaId` | Accepting `price` or `name` from the client |
| D6 | Freeze snapshot on `OrderPlacedEvent` | Never freezing; recomputing from the live area |
| D7 | Explicit setup for the delivery method | Auto-create at bootstrap or on every checkout |

---

## 4. Entity design

### 4.1 `DeliveryArea`

File: `entities/delivery-area.entity.ts`

```ts
import { DeepPartial } from '@vendure/common/lib/shared-types';
import {
  ChannelAware,
  Channel,
  LocaleString,
  Money,
  SoftDeletable,
  Translatable,
  VendureEntity,
} from '@vendure/core';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';
import { DeliveryAreaTranslation } from './delivery-area-translation.entity';

@Entity()
export class DeliveryArea extends VendureEntity
  implements Translatable, ChannelAware, SoftDeletable {

  constructor(input?: DeepPartial<DeliveryArea>) {
    super(input);
  }

  name: LocaleString;

  description: LocaleString;

  @Column({ default: true })
  enabled: boolean;

  @Money()
  price: number;

  @Column({ default: 0 })
  sortOrder: number;

  @Column({ type: Date, nullable: true })
  deletedAt: Date | null;

  @OneToMany(() => DeliveryAreaTranslation, t => t.base, { eager: true })
  translations: DeliveryAreaTranslation[];

  @ManyToMany(() => Channel)
  @JoinTable()
  channels: Channel[];

  get isAvailable(): boolean {
    return this.enabled && this.deletedAt == null;
  }
}
```

Notes:

- `@Money()` is applied at bootstrap by `setMoneyStrategy`, so the column type follows the configured `MoneyStrategy` (integer minor units by default). Do not use a raw `@Column('int')`.
- `name` and `description` are declared as `LocaleString` but are **not** columns. `TranslatorService.translate(entity, ctx)` populates them from the eager `translations` relation. This mirrors `ShippingMethod`, which declares the same two locale fields. Without these declarations, `Translated<DeliveryArea>` has no `name` and the resolvers will not typecheck.
- `@ManyToMany(() => Channel)` without an inverse side is valid; `Asset` and `Order` use the same unidirectional pattern in Vendure 3.7.1.
- `isAvailable` is a plain getter. Expose it in the Admin API only.
- `deletedAt` is exposed in the Admin API but not the Shop API.

### 4.2 `DeliveryAreaTranslation`

File: `entities/delivery-area-translation.entity.ts`

```ts
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { VendureEntity } from '@vendure/core';
import { Column, Entity, Index, ManyToOne } from 'typeorm';
import { DeliveryArea } from './delivery-area.entity';

@Entity()
export class DeliveryAreaTranslation extends VendureEntity {
  @Column('varchar')
  languageCode: LanguageCode;

  @Column({ default: '' })
  name: string;

  @Column({ default: '' })
  description: string;

  @Index()
  @ManyToOne(() => DeliveryArea, base => base.translations, { onDelete: 'CASCADE' })
  base: DeliveryArea;
}
```

Follows `ShippingMethodTranslation` exactly. No `customFields` column is needed because the plugin does not configure custom fields for this entity.

### 4.3 `OrderDelivery`

File: `entities/order-delivery.entity.ts`

```ts
import { ID } from '@vendure/common/lib/shared-types';
import {
  EntityId,
  Money,
  Order,
  VendureEntity,
} from '@vendure/core';
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
} from 'typeorm';
import { DeliveryArea } from './delivery-area.entity';

@Entity()
export class OrderDelivery extends VendureEntity {
  @EntityId()
  orderId: ID;

  @OneToOne(() => Order, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'orderId' })
  order: Order;

  @EntityId({ nullable: true })
  deliveryAreaId: ID | null;

  @Index()
  @ManyToOne(() => DeliveryArea, { nullable: true, onDelete: 'SET NULL' })
  deliveryArea: DeliveryArea | null;

  @Column()
  name: string;

  @Money()
  listPrice: number;

  @Column()
  listPriceIncludesTax: boolean;

  @Column('float')
  taxRate: number;

  @Money()
  priceWithTax: number;

  @EntityId()
  channelId: ID;

  @Column()
  selectedAt: Date;

  @Column({ nullable: true })
  frozenAt: Date | null;
}
```

The explicit `orderId` mirrors Vendure's `@EntityId()` + relation pattern and gives `repository.upsert(..., ['orderId'])` a real conflict target. The `@OneToOne` + `@JoinColumn` adds a unique constraint on `orderId`, so an order can only have one snapshot.

Notes:

- `@OneToOne` + `@JoinColumn` creates a unique constraint on `orderId`, guaranteeing one snapshot per order.
- The `@EntityId()` + `@ManyToOne()` pair mirrors `ShippingLine.shippingMethodId` / `shippingMethod`. The join column is `deliveryAreaId`.
- `deliveryAreaId` is stored explicitly so the original id survives even if the relation is later nulled by a hard delete.
- `name`, `listPrice`, `listPriceIncludesTax`, `taxRate`, and `priceWithTax` are the historical snapshot.
- `channelId` is copied from `ctx.channelId` at selection time for audit and reporting.
- `selectedAt` is set when the customer selects the area. `frozenAt` is set when the order is placed.

### 4.4 Entity relationship diagram

```
Channel ──< (auto-generated join table) >── DeliveryArea ──< DeliveryAreaTranslation
                                          │
                                          │ 1
                                          │
                                          │ *
                                      OrderDelivery ──1── Order
```

`OrderDelivery` is one-to-one with `Order`. The `DeliveryArea` relation is many-to-one and nullable so a hard delete can set it null while the snapshot columns remain.

### 4.5 Field semantics

| Entity | Field | Type | Meaning |
|---|---|---|---|
| `DeliveryArea` | `id` | ID | Primary key |
| | `enabled` | boolean | Merchant toggle. `false` hides it from new checkouts. |
| | `price` | Money | Customer-facing delivery charge in channel currency minor units |
| | `sortOrder` | int | Display order in admin and storefront |
| | `deletedAt` | Date \| null | Soft-delete timestamp. Non-null = archived. |
| | `translations` | 1..n | Localized name/description |
| | `channels` | n..m | Vendure channel assignment |
| `DeliveryAreaTranslation` | `languageCode` | LanguageCode | Translation language |
| | `name` | string | Area name shown to customers |
| | `description` | string | Optional customer-facing description |
| `OrderDelivery` | `orderId` | ID | Owning order id (unique via `@OneToOne`) |
| | `order` | Order | Owning order |
| | `deliveryAreaId` | ID \| null | Original area id |
| | `deliveryArea` | DeliveryArea \| null | Live relation for traceability |
| | `name` | string | Frozen area name |
| | `listPrice` | Money | Frozen net shipping price |
| | `listPriceIncludesTax` | boolean | Frozen tax-inclusion flag |
| | `taxRate` | float | Frozen tax rate |
| | `priceWithTax` | Money | Frozen gross shipping price |
| | `channelId` | ID | Channel at selection time |
| | `selectedAt` | Date | When the customer selected the area |
| | `frozenAt` | Date \| null | When the order was placed |

### 4.6 Indexes and constraints

| Index | Purpose |
|---|---|
| `OrderDelivery(orderId)` unique (via `@OneToOne`) | One snapshot per order |
| `OrderDelivery(deliveryAreaId)` | Historical lookups by area |
| `DeliveryAreaTranslation(baseId)` | Translation joins |
| `DeliveryArea(deletedAt)` | List filtering |
| `DeliveryArea(enabled)` | Checkout filtering (optional; table is small) |
| `DeliveryArea(sortOrder)` | Ordering (optional) |

Do not add a unique constraint on `DeliveryArea` name. Two areas may legitimately share a name in different languages or in different channels. The service can warn about duplicate names within a channel but must not fail hard unless product decides otherwise.

### 4.7 Soft delete

- `deleteDeliveryArea` sets `deletedAt = new Date()` and saves.
- All admin list queries exclude `deletedAt` unless `includeArchived: true`.
- All shop queries exclude `deletedAt`.
- `findOne` for admin can include archived areas so the detail page can show them read-only.
- The snapshot relation remains valid because the row is not physically removed.
- Hard delete is not exposed through the API. If a future data-retention policy requires it, run it only after confirming no `OrderDelivery` rows reference the area, or rely on `onDelete: 'SET NULL'` and keep the snapshot columns.

### 4.8 Channel awareness

- `DeliveryArea` implements `ChannelAware`.
- Create: `channelService.assignToCurrentChannel(area, ctx)`.
- Read/list: `listQueryBuilder.build(..., { channelId: ctx.channelId })` or `connection.findOneInChannel(...)`.
- Update/delete: load through the channel-scoped finder before mutating.
- The delivery `ShippingMethod` is also channel-scoped via `shippingMethodService.create` / `assignToCurrentChannel`.
- `OrderDelivery.channelId` records the channel at selection time.

### 4.9 Migration notes

Current state: `dbConnectionOptions.synchronize: true`, no migrations directory.

- In development, the new entities are created automatically by TypeORM synchronization.
- Before production, the project must:
  1. Set `synchronize: false`.
  2. Generate a baseline migration for the existing schema.
  3. Generate a migration for `DeliveryArea`, `DeliveryAreaTranslation`, and `OrderDelivery`.
  4. Run migrations as part of deployment.
- This is a prerequisite for production, not a blocker for development. It is tracked in the roadmap (Phase 0 and Phase 6).

### 4.10 Future extension: per-currency prices

The MVP stores one `price` per area. If the channel has multiple currencies enabled, the same numeric minor-unit amount would be interpreted in each order currency, which is wrong.

Options for Phase 2:

1. Add `DeliveryAreaPrice` (`area`, `currencyCode`, `price`) and resolve by `ctx.currencyCode`.
2. Keep one price and restrict delivery-area checkout to the channel's default currency.
3. Add a manual exchange-rate table and convert.

Option 1 is the correct long-term model. It is called out in §8.4 and §15 so it is not forgotten.

---

## 5. Admin workflow

### 5.1 Navigation

The dashboard's default `settings` nav section contains `Shipping Methods` at order `600` (verified in `@vendure/dashboard/src/lib/framework/defaults.ts`). Add the new item to the same section:

```ts
navMenuItem: {
  sectionId: 'settings',
  title: 'Delivery Areas',
  url: '/delivery-areas',
  order: 650,
  requiresPermission: ['ReadDeliveryArea'],
}
```

This yields **Settings → Delivery Areas**, immediately below **Shipping Methods**. The dashboard's nav model is a flat section with items; there is no native nested "Shipping" subgroup. If the literal path **Settings → Shipping → Delivery Areas** is a hard requirement, add a custom `navSections` entry named `Shipping` and place both `Shipping Methods` and `Delivery Areas` there. That is a cosmetic change and can be decided during UI review (see §15, Q1).

### 5.2 List page

Use `ListPage` from `@vendure/dashboard`. It expects a paginated query with `items` and `totalItems`, and supports `onSearchTermChange`, `customizeColumns`, `additionalColumns`, `defaultVisibility`, `defaultSort`, and children as action-bar items.

Proposed columns:

| Column | Source | Rendering |
|---|---|---|
| Name | `name` | `DetailPageButton` linking to the detail page |
| Charge | `price` | Money cell with channel currency |
| Enabled | `enabled` | Badge / switch |
| Availability | `isAvailable` | `Available` / `Unavailable` badge |
| Sort order | `sortOrder` | Number |
| Updated | `updatedAt` | Relative date |

Features:

- Search by name: `onSearchTermChange={term => ({ name: { contains: term } })}`.
- Filter by enabled: a filter control that maps to `filter.enabled.eq`.
- Filter by archived: `includeArchived` toggle (custom argument, see §7.1) or a `deletedAt` filter.
- Create button: `ActionBarItem` with `itemId="create-button"` and a `Button` linking to `./new`, gated by `requiresPermission={['CreateDeliveryArea']}`.
- Row action: `DetailPageButton`.
- Archive action: `deleteMutation` on `ListPage` adds a menu item labelled "Delete" by default. Since archiving is a soft delete, prefer a custom bulk action or a custom row action component that calls `deleteDeliveryArea` and renders the label **Archive**. If `deleteMutation` is used for speed, the API mutation name and copy should still make clear that the row is archived, not destroyed.

### 5.3 Create and edit page

Use the same custom detail-page pattern as Vendure's shipping method detail page (`Page`, `PageTitle`, `PageActionBar`, `PageBlock`, `DetailFormGrid`, `FormFieldWrapper`, `TranslatableFormFieldWrapper`, `useDetailPage`, `detailPageRouteLoader`). This is more reliable than the auto-generated `DetailPage` because:

- The price needs `MoneyInput`, and `DetailPage`'s auto field renderer does not map the `Money` scalar.
- Translations need the standard translatable field wrapper.
- The enable/disable toggle and sort order need explicit layout.

Form fields:

| Field | Input | Validation |
|---|---|---|
| Name (per language) | `Input` | Required, trimmed, max 120 chars |
| Description (per language) | `Textarea` / rich text | Optional, max 5,000 chars |
| Charge | `MoneyInput` | Required, integer minor units, `>= 0` |
| Enabled | `Switch` / checkbox | Boolean |
| Sort order | Number input | Integer, `>= 0` |

Create flow:

1. Detect create mode with `NEW_ENTITY_PATH` (`'new'`) from `@vendure/dashboard`, exactly as `shipping-methods_.$id.tsx` does.
2. `useDetailPage` with `createDocument`, `updateDocument`, `queryDocument`, `setValuesForUpdate`.
3. On success, navigate to `../$id` with the new id (same pattern as `shipping-methods_.$id.tsx`).
4. Show a success toast.

Edit flow:

1. Load by id.
2. If archived, render read-only and show an **Archived** banner.
3. On success, reset the form and show a toast.

### 5.4 Enable / disable

Two equivalent paths:

- Edit the area and toggle `enabled`.
- A quick toggle in the list row that calls `updateDeliveryArea({ id, enabled })`.

Behavior:

- Disabling hides the area from `activeDeliveryAreas` immediately.
- Active carts that already selected it will lose the delivery line on the next `applyPriceAdjustments` (because the checker returns `false`), so the customer must reselect. This is intentional and safe.
- Disabling does not affect historical orders.

### 5.5 Delete / archive

- The UI label is **Archive**.
- Calls `deleteDeliveryArea(id)`.
- Returns `DeletionResponse` with `result: DELETED`.
- The area disappears from the default list and from checkout.
- The row and snapshot remain in the database.
- The detail page can be opened from an "Archived" filter and shows a read-only view.
- A future **Restore** action can set `deletedAt = null` via `updateDeliveryArea` if product wants it. Not in MVP.

### 5.6 Search, filter, sort

- Search: name contains, case-insensitive via Vendure's `StringOperators.contains`.
- Filter: `enabled`, `isAvailable` (client-side or a dedicated filter field), `deletedAt` (archived), price range.
- Sort: `name`, `price`, `sortOrder`, `updatedAt`.
- Default sort: `sortOrder ASC, name ASC`. `ListQueryBuilder` supports sorting on translatable fields by joining the translation alias, so `name` is a valid sort key. The service supplies this default only when the client sends no sort.

### 5.7 Availability and usage

- `isAvailable` = `enabled && !deletedAt`. Show as a badge.
- Optional detail-only field `activeOrderCount`: number of active orders whose `OrderDelivery.deliveryAreaId` matches. Implement with a single grouped query, not N+1.
- Optional list field `lastUsedAt`: max `OrderDelivery.selectedAt` for the area. Useful for cleanup decisions.
- Do not show courier or tracking data. None exists.

### 5.8 Permissions

Define once:

```ts
// permissions.ts
import { CrudPermissionDefinition } from '@vendure/core';

export const deliveryAreaPermission = new CrudPermissionDefinition('DeliveryArea');
```

Yields:

- `CreateDeliveryArea`
- `ReadDeliveryArea`
- `UpdateDeliveryArea`
- `DeleteDeliveryArea`

Apply with `@Allow(...)` on the admin resolver. The dashboard uses `requiresPermission` on the nav item and create button. `getAllPermissionsMetadata` merges `authOptions.customPermissions` into the full permission list, so the superadmin role receives the new permissions on bootstrap without extra wiring.

### 5.9 Validation and UX states

| State | UI |
|---|---|
| Loading list | Skeleton / `ListPage` loading state |
| Empty list | Empty state with **Create delivery area** CTA |
| Save success | Toast |
| Save failure | Toast with server message |
| Archived area | Read-only banner, disabled form controls |
| Duplicate name in channel | Inline warning or toast (soft warning, not a hard block unless product decides) |
| Missing delivery shipping method | Warning banner on the list page with a **Repair** action |

### 5.10 Order detail block

Add a read-only dashboard `pageBlock` on `pageId: 'order-detail'` that shows:

- Delivery area name (snapshot)
- Charge (`priceWithTax`)
- Selected at
- Frozen at
- Area id (for support)

Implementation:

- `detailForms: [{ pageId: 'order-detail', extendDetailDocument: ... }]` to add `deliveryArea { ... }` to the order detail query.
- `pageBlocks: [{ id: 'order-delivery-area', location: { pageId: 'order-detail', position: { blockId: 'customer', order: 'after' }, column: 'side' }, component: OrderDeliveryBlock, requiresPermission: ['ReadOrder'] }]`. `customer` is a real side-column block in `order-detail-shared.tsx`; confirm the id in developer mode before shipping, since dashboard block ids are not a stable public API.

---

## 6. Checkout workflow

### 6.1 Step sequence

Keep the existing order:

```
contact (guest only) → shipping address → delivery area → payment → review
```

- The **shipping address** step remains a full free-text address (name, street, city, province, postal code, country, phone). It is not tied to the area.
- The **delivery** step becomes a delivery-area selector. It no longer shows Vendure shipping methods, couriers, cities, zones, or providers.
- The delivery step is complete when the order has a delivery-area snapshot and a shipping line.

### 6.2 Data fetching

In `checkout/page.tsx`, add `activeDeliveryAreas` to the parallel fetch:

```ts
const [orderRes, addressesRes, countries, deliveryAreasRes, paymentMethodsRes] =
  await Promise.all([
    query(GetActiveOrderForCheckoutQuery, {}, { useAuthToken: true, currencyCode }),
    isGuest ? Promise.resolve({ data: { activeCustomer: null } }) : query(GetCustomerAddressesQuery, {}, { useAuthToken: true }),
    getAvailableCountriesCached(locale),
    query(GetActiveDeliveryAreasQuery, {}, { useAuthToken: true, currencyCode }),
    query(GetEligiblePaymentMethodsQuery, {}, { useAuthToken: true, currencyCode }),
  ]);
```

Remove `GetEligibleShippingMethodsQuery` from the checkout page if nothing else uses it. The `shippingMethods` provider field can be removed or kept temporarily; the delivery step should use `deliveryAreas`.

Pass `deliveryAreas` into `CheckoutProvider`:

```ts
<CheckoutProvider
  order={activeOrder}
  addresses={addresses}
  countries={countries}
  deliveryAreas={deliveryAreasRes.data.activeDeliveryAreas}
  paymentMethods={paymentMethods}
  isGuest={isGuest}
>
```

### 6.3 Selection mutation

Add to `lib/vendure/mutations.ts`:

```graphql
mutation SetOrderDeliveryArea($input: SetOrderDeliveryAreaInput!) {
  setOrderDeliveryArea(input: $input) {
    ... on Order {
      id
      state
      shipping
      shippingWithTax
      total
      totalWithTax
      deliveryArea {
        deliveryAreaId
        name
        price
        priceWithTax
        selectedAt
      }
      shippingLines {
        id
        priceWithTax
        shippingMethod {
          id
          name
          code
        }
      }
    }
    ... on DeliveryAreaNotFoundError {
      errorCode
      message
    }
    ... on DeliveryAreaIneligibleError {
      errorCode
      message
      reason
    }
    ... on DeliveryAreaConfigurationError {
      errorCode
      message
    }
    ... on NoActiveOrderError {
      errorCode
      message
    }
    ... on OrderModificationError {
      errorCode
      message
    }
    ... on IneligibleShippingMethodError {
      errorCode
      message
    }
  }
}
```

Add a server action in `checkout/actions.ts`:

```ts
export async function setDeliveryArea(deliveryAreaId: string) {
  const result = await mutate(
    SetOrderDeliveryAreaMutation,
    { input: { deliveryAreaId } },
    { useAuthToken: true },
  );

  const payload = result.data.setOrderDeliveryArea;

  if (payload.__typename !== 'Order') {
    throw new Error(
      payload.__typename === 'DeliveryAreaIneligibleError'
        ? payload.reason ?? payload.message
        : payload.message,
    );
  }

  const locale = await getLocale();
  revalidatePath(`/${locale}/checkout`);
}
```

The storefront should surface a friendly message per `__typename` (see §12.3).

### 6.4 Server-side validation and pricing

The resolver is the only place that trusts the request, and it trusts only `deliveryAreaId`.

```ts
@Transaction()
@Mutation()
@Allow(Permission.Owner)
async setOrderDeliveryArea(
  @Ctx() ctx: RequestContext,
  @Args('input') input: SetOrderDeliveryAreaInput,
): Promise<SetOrderDeliveryAreaResult> {
  if (!ctx.authorizedAsOwnerOnly) {
    return new NoActiveOrderError();
  }

  const order = await this.activeOrderService.getActiveOrder(ctx, undefined);
  if (!order) {
    return new NoActiveOrderError();
  }

  const result = await this.deliveryAreaService.setOrderDeliveryArea(ctx, order, input.deliveryAreaId);
  return result;
}
```

Service logic:

```ts
async setOrderDeliveryArea(ctx, order, deliveryAreaId) {
  // Mirrors OrderService.assertAddingItemsState: only AddingItems (or Draft) may change shipping.
  if (order.state !== 'AddingItems' && order.state !== 'Draft') {
    return new OrderModificationError();
  }

  const area = await this.findOneActiveInChannel(ctx, deliveryAreaId);
  if (!area) {
    return new DeliveryAreaNotFoundError();
  }

  const method = await this.getDeliveryShippingMethod(ctx);
  if (!method) {
    return new DeliveryAreaConfigurationError(
      'Delivery shipping method is not configured for this channel.',
    );
  }

  await this.upsertSnapshot(ctx, order, area);
  const shippingResult = await this.orderService.setShippingMethod(ctx, order.id, [method.id]);

  if (isGraphQlErrorResult(shippingResult)) {
    return shippingResult;
  }

  return this.orderService.findOne(ctx, order.id, ['lines', 'shippingLines', 'shippingLines.shippingMethod']);
}
```

Validation order matters:

1. Auth/active order.
2. Order state (`AddingItems` or `Draft`).
3. Area exists, is enabled, is not archived, and belongs to `ctx.channelId`.
4. Delivery method exists for the channel.
5. Snapshot write.
6. Shipping method application (which recalculates totals).

If step 6 fails, the transaction rolls back the snapshot write.

### 6.5 Totals and payment gate

After `setOrderDeliveryArea` succeeds:

- `order.shippingWithTax` equals the area charge (plus any configured tax).
- `order.totalWithTax` includes it.
- `order.shippingLines` has exactly the delivery line.
- `transitionOrderToState('ArrangingPayment')` succeeds because the shipping line exists.

If the customer tries to pay without an area:

- `setOrderDeliveryArea` was never called → no snapshot → checker returns `false` → no shipping line.
- The default order process rejects the transition with `cannot-transition-to-payment-without-shipping-method`.
- The storefront's review step also disables the place-order button when `order.shippingLines` is empty.

### 6.6 Snapshot freeze

- On selection, `OrderDelivery` stores the current area name and charge.
- On `OrderPlacedEvent`, a subscriber updates `OrderDelivery` with the final `ShippingLine` values and sets `frozenAt`.
- After that, no code path writes to the snapshot except an explicit future migration or support tool.

Subscriber sketch:

```ts
@Injectable()
export class OrderDeliverySnapshotSubscriber implements OnApplicationBootstrap {
  constructor(
    private eventBus: EventBus,
    private deliveryAreaService: DeliveryAreaService,
  ) {}

  onApplicationBootstrap() {
    this.eventBus.ofType(OrderPlacedEvent).subscribe(async event => {
      await this.deliveryAreaService.freezeSnapshot(event.ctx, event.order);
    });
  }
}
```

The subscriber must be listed in the plugin's `providers` (see §3.5) so Nest instantiates it and `onApplicationBootstrap` runs. Use `eventBus.ofType(...)` rather than a filter on all events.

`freezeSnapshot`:

```ts
async freezeSnapshot(ctx, order) {
  const snapshot = await this.getOrderDelivery(ctx, order.id);
  if (!snapshot) return;

  const line = order.shippingLines?.find(
    l => l.shippingMethod?.code === DELIVERY_METHOD_CODE,
  );

  if (line) {
    snapshot.listPrice = line.listPrice;
    snapshot.listPriceIncludesTax = line.listPriceIncludesTax;
    snapshot.taxRate = line.taxRate;
    snapshot.priceWithTax = line.priceWithTax;
  }

  snapshot.frozenAt = new Date();
  await this.connection.getRepository(ctx, OrderDelivery).save(snapshot);
}
```

If the shipping line is missing at placement (should not happen because the order process blocks it), keep the selection-time values and log a warning.

### 6.7 Edge cases

| Case | Behavior |
|---|---|
| Area disabled while a cart is open | Next `applyPriceAdjustments` removes the delivery line; the checkout shows the delivery step as incomplete; the customer must reselect. |
| Area archived while a cart is open | Same as disabled. `activeDeliveryAreas` no longer returns it. |
| Area price changed while a cart is open | The calculator reads the live price on the next recalculation. The customer sees the current price. The snapshot is refreshed on selection and frozen at placement. |
| Area deleted (hard) after placement | Snapshot columns remain; `deliveryArea` relation becomes null; historical display still works. |
| Currency switched after selection | The shipping line is recalculated by `applyPriceAdjustments`; the area price is interpreted in the new currency (see §8.4 risk). |
| Two browser tabs select different areas | Last write wins. The unique `OrderDelivery.orderId` constraint prevents duplicates. |
| Customer calls `setOrderShippingMethod` directly | The checker returns `false` without a snapshot, so Vendure returns `IneligibleShippingMethodError`. |
| Channel has other shipping methods configured | When the delivery method becomes ineligible, `applyPriceAdjustments` may substitute the cheapest other eligible method instead of removing the line. See the risk note below. |
| Customer calls `setOrderCustomFields` | It cannot touch `OrderDelivery`. The snapshot is safe. |
| Delivery method missing | `DeliveryAreaConfigurationError`; the admin list page shows a repair banner. |
| No active areas | The delivery step shows an empty state and blocks progress. |

**Risk note — other shipping methods.** `OrderCalculator.applyShipping` (in `order-calculator.js`) re-tests the current method. If it is no longer eligible, it asks `shippingCalculator.getEligibleShippingMethods(ctx, order, [currentMethodId])` and, if anything is returned, replaces the shipping line with the cheapest eligible method instead of removing it. In the intended setup the delivery method is the only shipping method in the channel, so the list is empty and the line is removed. If the merchant later adds ordinary shipping methods, those could be substituted when an area is disabled. Two mitigations:

1. Keep the delivery method as the only shipping method available at checkout for channels that use delivery areas.
2. Add an `eligible` guard to other methods' checkers that returns `false` when the order has an `OrderDelivery` snapshot (or when the channel has delivery areas enabled).

The plan recommends option 1 for the MVP and documents option 2 as the Phase 2 hardening step.

### 6.8 Storefront files to change

| File | Change |
|---|---|
| `lib/vendure/queries.ts` | Add `GetActiveDeliveryAreasQuery`; add `deliveryArea { ... }` to `GetActiveOrderForCheckoutQuery`. |
| `lib/vendure/mutations.ts` | Add `SetOrderDeliveryAreaMutation`. |
| `checkout/page.tsx` | Fetch `activeDeliveryAreas`; pass to provider; drop `GetEligibleShippingMethodsQuery` if unused. |
| `checkout/checkout-provider.tsx` | Replace `shippingMethods` with `deliveryAreas`; add `DeliveryAreaQuote` type. |
| `checkout/types.ts` | No manual type needed for the snapshot: `CheckoutOrder` is derived from `GetActiveOrderForCheckoutQuery`, so adding `deliveryArea { ... }` to that query exposes it. Add a `DeliveryAreaQuote` type for the provider list. |
| `checkout/checkout-flow.tsx` | Completion check stays `order.shippingLines.length > 0`; optionally also require `order.deliveryArea`. |
| `checkout/steps/delivery-step.tsx` | Replace shipping-method radio with delivery-area radio. |
| `checkout/actions.ts` | Add `setDeliveryArea`; keep `setShippingMethod` only if still used elsewhere. |
| `checkout/steps/review-step.tsx` | Show `order.deliveryArea?.name` next to the delivery charge. |
| `checkout/order-summary.tsx` | No change; `order.shippingWithTax` already reflects the area charge. |
| `order-confirmation/[code]/order-confirmation.tsx` | Optionally show the area name. |
| `account/orders/[code]/order-detail.tsx` | Show the area name from `order.deliveryArea?.name`. |
| i18n messages | Add delivery-area labels and error messages. |

### 6.9 Delivery step UI

```tsx
export default function DeliveryStep({ onComplete }: DeliveryStepProps) {
  const t = useTranslations("Checkout");
  const locale = useLocale();
  const intlLocale = toIntlLocale(locale);
  const router = useRouter();
  const { deliveryAreas, order } = useCheckout();
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(() => {
    if (order.deliveryArea?.deliveryAreaId) {
      const stillAvailable = deliveryAreas.some(
        area => area.id === order.deliveryArea?.deliveryAreaId,
      );
      if (stillAvailable) {
        return order.deliveryArea.deliveryAreaId;
      }
    }
    return deliveryAreas.length === 1 ? deliveryAreas[0].id : null;
  });
  const [submitting, setSubmitting] = useState(false);

  const handleContinue = async () => {
    if (!selectedAreaId) return;
    setSubmitting(true);
    try {
      await setDeliveryAreaAction(selectedAreaId);
      router.refresh();
      onComplete();
    } catch (error) {
      console.error("Error setting delivery area:", error);
    } finally {
      setSubmitting(false);
    }
  };

  if (deliveryAreas.length === 0) {
    return (
      <div className="text-center py-8">
        <p className="text-muted-foreground">{t("noDeliveryAreas")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h3 className="font-semibold">{t("selectDeliveryArea")}</h3>
      <RadioGroup value={selectedAreaId ?? ""} onValueChange={setSelectedAreaId}>
        {deliveryAreas.map(area => (
          <Label key={area.id} htmlFor={area.id} className="cursor-pointer">
            <Card className="p-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 flex-1">
                  <RadioGroupItem value={area.id} id={area.id} />
                  <MapPin className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="font-medium">{area.name}</p>
                    {area.description && (
                      <p className="text-sm text-muted-foreground mt-1">{area.description}</p>
                    )}
                  </div>
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="font-semibold">
                    {area.priceWithTax === 0
                      ? t("free")
                      : (area.priceWithTax / 100).toLocaleString(intlLocale, {
                          style: "currency",
                          currency: order.currencyCode,
                        })}
                  </p>
                </div>
              </div>
            </Card>
          </Label>
        ))}
      </RadioGroup>
      <Button
        onClick={handleContinue}
        disabled={!selectedAreaId || submitting}
        className="w-full"
      >
        {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {t("continueToPayment")}
      </Button>
    </div>
  );
}
```

Notes:

- Use a map/pin icon instead of a truck icon to avoid implying a courier.
- Do not render a city/zone selector.
- Do not send `price` anywhere.
- If the order already has a snapshot, preselect it.
- If the previously selected area is gone, `order.deliveryArea` is still present (historical snapshot) but `deliveryAreas` does not contain it. In that case, do not preselect it; show a notice that the area is no longer available and require a new selection.

### 6.10 Confirmation and history

- Order confirmation: show the area name and charge from `order.deliveryArea`.
- Account order detail: show the area name and charge from `order.deliveryArea`.
- If `order.deliveryArea` is null (legacy order), show the shipping line name and price as before.

---

## 7. Admin and Shop API design

### 7.1 Admin API schema

File: `api/admin/delivery-area-admin.schema.graphql`

```graphql
type DeliveryArea implements Node {
  id: ID!
  createdAt: DateTime!
  updatedAt: DateTime!
  name: String!
  description: String!
  price: Money!
  priceWithTax: Money!
  enabled: Boolean!
  sortOrder: Int!
  deletedAt: DateTime
  isAvailable: Boolean!
  activeOrderCount: Int!
  translations: [DeliveryAreaTranslation!]!
}

type DeliveryAreaTranslation {
  id: ID!
  createdAt: DateTime!
  updatedAt: DateTime!
  languageCode: LanguageCode!
  name: String!
  description: String!
}

type DeliveryAreaList implements PaginatedList {
  items: [DeliveryArea!]!
  totalItems: Int!
}

# Generated by generateListOptions
input DeliveryAreaListOptions

input DeliveryAreaTranslationInput {
  id: ID
  languageCode: LanguageCode!
  name: String!
  description: String
}

input CreateDeliveryAreaInput {
  enabled: Boolean
  price: Money!
  sortOrder: Int
  translations: [DeliveryAreaTranslationInput!]!
}

input UpdateDeliveryAreaInput {
  id: ID!
  enabled: Boolean
  price: Money
  sortOrder: Int
  translations: [DeliveryAreaTranslationInput!]
}

extend type Query {
  deliveryAreas(options: DeliveryAreaListOptions, includeArchived: Boolean): DeliveryAreaList!
  deliveryArea(id: ID!): DeliveryArea
}

extend type Mutation {
  createDeliveryArea(input: CreateDeliveryAreaInput!): DeliveryArea!
  updateDeliveryArea(input: UpdateDeliveryAreaInput!): DeliveryArea!
  deleteDeliveryArea(id: ID!): DeletionResponse!
}

type DeliveryAreaSnapshot {
  deliveryAreaId: ID
  name: String!
  price: Money!
  priceWithTax: Money!
  selectedAt: DateTime!
  frozenAt: DateTime
}

extend type Order {
  deliveryArea: DeliveryAreaSnapshot
}
```

Notes:

- `input DeliveryAreaListOptions` is declared empty and filled by `generateListOptions`. This is the same pattern as `input ShippingMethodListOptions` in Vendure core.
- `includeArchived` is a custom argument; the service applies `deletedAt` filtering.
- `priceWithTax` is computed by the resolver from `price` and the configured tax rate (MVP: equal to `price`).
- `activeOrderCount` is declared non-null, so the resolver must always return a number. Implement it with one grouped query (or return `0` when the count is not loaded). If the team does not want the extra query, drop the field from the schema rather than leaving it nullable.
- The Admin API and Shop API are separate schemas, so `DeliveryAreaSnapshot` and `extend type Order` are declared in both. The same `OrderDeliveryEntityResolver` is registered against both, so `order.deliveryArea` works in the dashboard and the storefront.

### 7.2 Shop API schema

File: `api/shop/delivery-area-shop.schema.graphql`

```graphql
type DeliveryAreaQuote {
  id: ID!
  name: String!
  description: String!
  price: Money!
  priceWithTax: Money!
}

type DeliveryAreaSnapshot {
  deliveryAreaId: ID
  name: String!
  price: Money!
  priceWithTax: Money!
  selectedAt: DateTime!
  frozenAt: DateTime
}

type DeliveryAreaNotFoundError implements ErrorResult {
  errorCode: ErrorCode!
  message: String!
}

type DeliveryAreaIneligibleError implements ErrorResult {
  errorCode: ErrorCode!
  message: String!
  reason: String
}

type DeliveryAreaConfigurationError implements ErrorResult {
  errorCode: ErrorCode!
  message: String!
}

input SetOrderDeliveryAreaInput {
  deliveryAreaId: ID!
}

union SetOrderDeliveryAreaResult =
    Order
  | DeliveryAreaNotFoundError
  | DeliveryAreaIneligibleError
  | DeliveryAreaConfigurationError
  | NoActiveOrderError
  | OrderModificationError
  | IneligibleShippingMethodError

extend type Query {
  activeDeliveryAreas: [DeliveryAreaQuote!]!
}

extend type Mutation {
  setOrderDeliveryArea(input: SetOrderDeliveryAreaInput!): SetOrderDeliveryAreaResult!
}

extend type Order {
  deliveryArea: DeliveryAreaSnapshot
}
```

Notes:

- `ErrorCode` values are generated automatically from the error type names:
  - `DeliveryAreaNotFoundError` → `DELIVERY_AREA_NOT_FOUND_ERROR`
  - `DeliveryAreaIneligibleError` → `DELIVERY_AREA_INELIGIBLE_ERROR`
  - `DeliveryAreaConfigurationError` → `DELIVERY_AREA_CONFIGURATION_ERROR`
- Do not declare `extend enum ErrorCode` manually. `generateErrorCodeEnum` runs after plugin schema extension and adds the values.
- The Shop `DeliveryAreaQuote` deliberately omits `enabled`, `deletedAt`, `sortOrder`, `channels`, and translations. Those are admin concerns.
- `Order.deliveryArea` is read-only and returns the snapshot, not the live entity.

### 7.3 Resolvers and permissions

Admin resolver:

```ts
@Resolver()
export class DeliveryAreaAdminResolver {
  constructor(private deliveryAreaService: DeliveryAreaService) {}

  @Query()
  @Allow(deliveryAreaPermission.Read)
  deliveryAreas(@Ctx() ctx: RequestContext, @Args() args: { options?: DeliveryAreaListOptions; includeArchived?: boolean }) {
    return this.deliveryAreaService.findAll(ctx, args.options, args.includeArchived);
  }

  @Query()
  @Allow(deliveryAreaPermission.Read)
  deliveryArea(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
    return this.deliveryAreaService.findOne(ctx, args.id);
  }

  @Transaction()
  @Mutation()
  @Allow(deliveryAreaPermission.Create)
  createDeliveryArea(@Ctx() ctx: RequestContext, @Args() args: { input: CreateDeliveryAreaInput }) {
    return this.deliveryAreaService.create(ctx, args.input);
  }

  @Transaction()
  @Mutation()
  @Allow(deliveryAreaPermission.Update)
  updateDeliveryArea(@Ctx() ctx: RequestContext, @Args() args: { input: UpdateDeliveryAreaInput }) {
    return this.deliveryAreaService.update(ctx, args.input);
  }

  @Transaction()
  @Mutation()
  @Allow(deliveryAreaPermission.Delete)
  deleteDeliveryArea(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
    return this.deliveryAreaService.softDelete(ctx, args.id);
  }

  @ResolveField()
  priceWithTax(@Parent() area: DeliveryArea) {
    // MVP: the area price is tax-inclusive with a 0% rate.
    return area.price;
  }
}
```

Decorators: `Resolver`, `Query`, `Mutation`, `Args`, `ResolveField`, and `Parent` come from `@nestjs/graphql`; `Ctx`, `Transaction`, `Allow`, and `RequestContext` come from `@vendure/core`.

Shop resolver:

```ts
@Resolver()
export class DeliveryAreaShopResolver {
  constructor(
    private deliveryAreaService: DeliveryAreaService,
    private activeOrderService: ActiveOrderService,
  ) {}

  @Query()
  activeDeliveryAreas(@Ctx() ctx: RequestContext) {
    return this.deliveryAreaService.findActiveQuotes(ctx);
  }

  @Transaction()
  @Mutation()
  @Allow(Permission.Owner)
  async setOrderDeliveryArea(
    @Ctx() ctx: RequestContext,
    @Args() args: { input: SetOrderDeliveryAreaInput },
  ): Promise<SetOrderDeliveryAreaResult> {
    if (!ctx.authorizedAsOwnerOnly) {
      return new NoActiveOrderError();
    }
    const order = await this.activeOrderService.getActiveOrder(ctx, undefined);
    if (!order) {
      return new NoActiveOrderError();
    }
    return this.deliveryAreaService.setOrderDeliveryArea(ctx, order, args.input.deliveryAreaId);
  }
}
```

Entity resolver:

```ts
@Resolver('Order')
export class OrderDeliveryEntityResolver {
  constructor(private deliveryAreaService: DeliveryAreaService) {}

  @ResolveField()
  async deliveryArea(@Ctx() ctx: RequestContext, @Parent() order: Order) {
    return this.deliveryAreaService.getSnapshotForOrder(ctx, order.id);
  }
}
```

Register this resolver in both `shopApiExtensions.resolvers` and `adminApiExtensions.resolvers` if the admin order detail also needs the field. The same class can be used in both.

The snapshot entity column is `listPrice`, but the GraphQL field is `price`. Map it in the service so the resolver returns exactly the shape the schema declares:

```ts
async getSnapshotForOrder(ctx: RequestContext, orderId: ID) {
  const snapshot = await this.connection.getRepository(ctx, OrderDelivery).findOne({
    where: { orderId },
  });
  if (!snapshot) {
    return null;
  }
  return {
    deliveryAreaId: snapshot.deliveryAreaId,
    name: snapshot.name,
    price: snapshot.listPrice,
    priceWithTax: snapshot.priceWithTax,
    selectedAt: snapshot.selectedAt,
    frozenAt: snapshot.frozenAt,
  };
}
```

### 7.4 Example operations

Admin list:

```graphql
query DeliveryAreas($options: DeliveryAreaListOptions) {
  deliveryAreas(options: $options) {
    items {
      id
      name
      description
      price
      enabled
      sortOrder
      isAvailable
      deletedAt
      updatedAt
    }
    totalItems
  }
}
```

Admin create:

```graphql
mutation CreateDeliveryArea($input: CreateDeliveryAreaInput!) {
  createDeliveryArea(input: $input) {
    id
    name
    price
    enabled
  }
}
```

Shop list:

```graphql
query ActiveDeliveryAreas {
  activeDeliveryAreas {
    id
    name
    description
    price
    priceWithTax
  }
}
```

Shop select:

```graphql
mutation SetOrderDeliveryArea($input: SetOrderDeliveryAreaInput!) {
  setOrderDeliveryArea(input: $input) {
    ... on Order {
      id
      shippingWithTax
      totalWithTax
      deliveryArea {
        deliveryAreaId
        name
        priceWithTax
      }
    }
    ... on DeliveryAreaIneligibleError {
      errorCode
      message
      reason
    }
  }
}
```

### 7.5 Pagination contract

- `DeliveryAreaList` implements `PaginatedList`.
- `items` and `totalItems` are required.
- `DeliveryAreaListOptions` provides `skip`, `take`, `sort`, `filter`, and `filterOperator`.
- The service uses `ListQueryBuilder` with `channelId: ctx.channelId` and `where: { deletedAt: IsNull() }` unless `includeArchived` is true.
- Default page size: let the dashboard decide; the service does not impose one.

### 7.6 Error types

Custom error classes:

```ts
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

  constructor(message: string) {
    super();
    this.message = message;
  }
}
```

`ErrorResult` (from `@vendure/core`) declares `readonly __typename`, `readonly errorCode`, and `readonly message`. Override `message` as a `readonly` field assigned in the constructor rather than a constructor parameter property, so the readonly contract is preserved. `isGraphQlErrorResult` is the correct guard for service return values.

### 7.7 `Order.deliveryArea` resolution

- The resolver loads `OrderDelivery` by `order.id`.
- If no snapshot exists, return `null`.
- Return `{ deliveryAreaId, name, price: listPrice, priceWithTax, selectedAt, frozenAt }`.
- Do not join to the live `DeliveryArea` for the name or price. The snapshot is authoritative.
- The resolver is read-only and does not require a special permission beyond reading the order.

### 7.8 Dashboard GraphQL documents

Put all dashboard operations in `dashboard/graphql.ts` using `graphql` from `@/gql`:

```ts
import { graphql } from '@/gql';

export const deliveryAreaListDocument = graphql(`
  query DeliveryAreaList($options: DeliveryAreaListOptions) {
    deliveryAreas(options: $options) {
      items {
        id
        name
        description
        price
        enabled
        sortOrder
        isAvailable
        deletedAt
        updatedAt
      }
      totalItems
    }
  }
`);

export const deliveryAreaDetailDocument = graphql(`
  query DeliveryAreaDetail($id: ID!) {
    deliveryArea(id: $id) {
      id
      name
      description
      price
      enabled
      sortOrder
      deletedAt
      translations {
        id
        languageCode
        name
        description
      }
    }
  }
`);

export const createDeliveryAreaDocument = graphql(`
  mutation CreateDeliveryArea($input: CreateDeliveryAreaInput!) {
    createDeliveryArea(input: $input) {
      id
      name
    }
  }
`);

export const updateDeliveryAreaDocument = graphql(`
  mutation UpdateDeliveryArea($input: UpdateDeliveryAreaInput!) {
    updateDeliveryArea(input: $input) {
      id
      name
    }
  }
`);

export const deleteDeliveryAreaDocument = graphql(`
  mutation DeleteDeliveryArea($id: ID!) {
    deleteDeliveryArea(id: $id) {
      result
      message
    }
  }
`);
```

The `@/gql` types are regenerated by the dashboard Vite plugin when the server starts.

---

## 8. Pricing strategy

### 8.1 Source of truth

The `DeliveryArea.price` column is the only source of truth for the customer-facing delivery charge.

- The storefront may display it, but never submits it.
- The `DeliveryAreaQuote` returned by `activeDeliveryAreas` is informational.
- The calculator reads the area row on the server at calculation time.
- The `OrderDelivery` snapshot records what was actually charged.

### 8.2 Money representation

- Use Vendure's `@Money()` decorator on `DeliveryArea.price`, `OrderDelivery.listPrice`, and `OrderDelivery.priceWithTax`.
- Values are integers in the channel's currency minor units (e.g., cents/poisha).
- The dashboard uses `MoneyInput`, which converts major units to minor units using the active channel currency.
- Reject non-integer or negative values in the service.

### 8.3 Tax

MVP recommendation:

- Return `priceIncludesTax: true` and `taxRate: 0` from the calculator.
- This makes the customer-facing charge exactly the configured area price.
- `ShippingLine.price` and `priceWithTax` are equal.

If the merchant wants tax on delivery later:

- Add optional `taxRate` and `includesTax` fields to `DeliveryArea` (or to the delivery method's calculator args).
- Mirror `defaultShippingCalculator`'s `taxSetting` behavior: `auto` uses `ctx.channel.pricesIncludeTax`.
- Update the calculator to return the configured rate.
- Update the snapshot to store the rate and gross price.
- Add tests for inclusive and exclusive tax.

Do not silently apply a tax rate. The MVP must be explicit.

### 8.4 Currency

- The area price is stored in the channel's default currency.
- Vendure does not convert shipping calculator output between currencies.
- If the channel has multiple currencies enabled, the same numeric amount is interpreted in the order currency, which is incorrect.
- MVP options:
  1. Restrict delivery-area checkout to the channel's default currency.
  2. Accept the limitation and document it for the merchant.
- Phase 2: add `DeliveryAreaPrice` rows keyed by `currencyCode` and resolve by `ctx.currencyCode`. The calculator returns the matching price; if no price exists for the currency, return `undefined` (area not available) or fall back to the default currency with an explicit conversion policy.

The storefront has a currency switcher (`switchCurrency`), so this is a real risk, not a hypothetical. Track it as a release blocker if the merchant enables multiple currencies.

### 8.5 Recalculation lifecycle

| Moment | What happens |
|---|---|
| Customer selects an area | `OrderService.setShippingMethod` → `applyPriceAdjustments` → calculator reads the live area price → shipping line written |
| Cart changes (quantity, items, address) | `applyPriceAdjustments` re-runs the checker and calculator; the shipping line is refreshed |
| Area price edited | The next recalculation uses the new price. In-flight carts see the new price. |
| Area disabled/archived | The checker returns `false`; the shipping line is removed on the next recalculation |
| Order placed | Snapshot frozen from the final shipping line |
| Order modified after placement | Vendure may recalculate shipping depending on the modification. The snapshot is not automatically updated unless the order is re-placed. Document this as expected Vendure behavior. |

### 8.6 Promotions and discounts

- Vendure promotions can target shipping lines and add adjustments.
- The area charge is the `listPrice`; promotions may reduce it.
- The snapshot stores the final `priceWithTax` at placement, including any shipping promotions, so historical display is accurate.
- The admin area price remains the list price, not the discounted price.

### 8.7 Free delivery

- `price = 0` is valid.
- The delivery method is still applied (a zero-value shipping line), so the order can transition to payment.
- The storefront shows "Free".
- Do not skip the shipping line for free delivery; that would break the order process.

### 8.8 No client price

- `SetOrderDeliveryAreaInput` has only `deliveryAreaId`.
- The resolver ignores any extra fields (GraphQL rejects unknown input fields by default).
- The calculator never reads request data.
- The snapshot is written from the server-loaded area row.

### 8.9 Independence from courier cost

- The area charge is a merchant pricing decision.
- No courier API is called.
- No courier cost is stored.
- No provider, service level, tracking number, or label is part of this feature.
- If a courier integration is added later, it must be a separate concern and must not alter the customer-facing area charge.

### 8.10 Future pricing rules

Possible later extensions, explicitly out of scope:

- Minimum order value for free delivery.
- Weight or quantity tiers.
- Distance-based pricing.
- Time-window or same-day surcharges.
- Per-currency prices.
- Promotional overrides scoped to an area.

If any of these are added, they belong in the calculator (or a pricing strategy invoked by it) and must be reflected in the snapshot.

---

## 9. Channel isolation

### 9.1 Model

The project uses Vendure's native `Channel` model. There is no Seller/multi-vendor layer. The plan reuses it:

- `DeliveryArea` implements `ChannelAware` (`channels: Channel[]`).
- `OrderDelivery.channelId` records the channel at selection time.
- The delivery `ShippingMethod` is assigned to the current channel.
- All queries and mutations use `ctx.channelId`.

### 9.2 Service scoping

Every service method takes `ctx` and scopes by channel:

```ts
findAll(ctx, options, includeArchived = false) {
  return this.listQueryBuilder.build(DeliveryArea, {
    ...options,
    sort: options?.sort?.length ? options.sort : ['sortOrder ASC', 'name ASC'],
  }, {
    relations: ['translations'],
    where: {
      ...(includeArchived ? {} : { deletedAt: IsNull() }),
    },
    channelId: ctx.channelId,
    ctx,
  })
    .getManyAndCount()
    .then(([items, totalItems]) => ({
      items: items.map(i => this.translator.translate(i, ctx)),
      totalItems,
    }));
}

async findOne(ctx, id) {
  const area = await this.connection.findOneInChannel(ctx, DeliveryArea, id, ctx.channelId, {
    relations: ['translations'],
  });
  return area ? this.translator.translate(area, ctx) : undefined;
}

async findOneActiveInChannel(ctx, id) {
  const area = await this.connection.findOneInChannel(ctx, DeliveryArea, id, ctx.channelId, {
    where: { deletedAt: IsNull(), enabled: true },
    relations: ['translations'],
  });
  return area ? this.translator.translate(area, ctx) : undefined;
}
```

`findOneInChannel` is the exact helper Vendure uses for channel-scoped entities. It returns `undefined` if the entity is not assigned to the channel.

Snapshot and method helpers used by `setOrderDeliveryArea`:

```ts
getOrderDelivery(ctx: RequestContext, orderId: ID) {
  return this.connection.getRepository(ctx, OrderDelivery).findOne({
    where: { orderId },
  });
}

async upsertSnapshot(ctx: RequestContext, order: Order, area: DeliveryArea) {
  const repo = this.connection.getRepository(ctx, OrderDelivery);
  const existing = await this.getOrderDelivery(ctx, order.id);

  if (existing?.frozenAt) {
    // Already placed: never rewrite history.
    return existing;
  }

  const snapshot = existing ?? repo.create({ orderId: order.id });
  snapshot.deliveryAreaId = area.id;
  snapshot.name = area.name;
  snapshot.listPrice = area.price;
  snapshot.listPriceIncludesTax = true;
  snapshot.taxRate = 0;
  snapshot.priceWithTax = area.price;
  snapshot.channelId = ctx.channelId;
  snapshot.selectedAt = existing?.selectedAt ?? new Date();
  snapshot.frozenAt = null;
  return repo.save(snapshot);
}

async getDeliveryShippingMethod(ctx: RequestContext) {
  const method = await this.connection.getRepository(ctx, ShippingMethod).findOne({
    where: {
      code: DELIVERY_METHOD_CODE,
      deletedAt: IsNull(),
      channels: { id: ctx.channelId },
    },
  });
  return method ?? undefined;
}
```

`upsertSnapshot` uses `@EntityId() orderId` as the conflict key and the `@OneToOne` unique constraint to guarantee one snapshot per order. It refuses to overwrite a frozen snapshot.

### 9.3 Shop query scoping

`activeDeliveryAreas` must:

- Use `ctx.channelId`.
- Filter `enabled = true`.
- Filter `deletedAt IS NULL`.
- Sort by `sortOrder ASC`, then by translated `name ASC` in memory (SQL cannot order by a translated column for the active locale in a single simple query).
- Return only `DeliveryAreaQuote` fields.

A cross-channel area id must never appear because the query never reads other channels.

```ts
async findActiveQuotes(ctx: RequestContext) {
  const repo = this.connection.getRepository(ctx, DeliveryArea);
  const areas = await repo.find({
    where: {
      enabled: true,
      deletedAt: IsNull(),
      channels: { id: ctx.channelId },
    },
    relations: ['translations'],
    order: { sortOrder: 'ASC', id: 'ASC' },
  });
  return areas.map(area => {
    const translated = this.translator.translate(area, ctx);
    return {
      id: translated.id,
      name: translated.name,
      description: translated.description,
      price: translated.price,
      priceWithTax: translated.price,
    };
  });
}
```

`findActiveQuotes` returns only the Shop quote shape, so admin-only fields cannot leak. Sorting by `name` in the requested locale requires sorting after translation, not in SQL; for the MVP, `sortOrder` plus `id` is deterministic and cheap. If locale-aware name sorting is required, sort the mapped array in memory.

### 9.4 Mutation scoping

`setOrderDeliveryArea` must:

- Load the area with `findOneActiveInChannel(ctx, id)`.
- Return `DeliveryAreaNotFoundError` if not found.
- Never trust the area's channel from the client.

This prevents an attacker from using an area id from another channel to influence pricing or availability.

### 9.5 Per-channel delivery method

`ensureDeliveryShippingMethod(ctx)` operates on `ctx.channelId`. In a multi-channel setup, each channel gets its own method. The setup script should iterate channels and create a method per channel:

```ts
const channels = await channelService.findAll(ctx);
for (const channel of channels.items) {
  const channelCtx = await requestContextService.create({
    apiType: 'admin',
    channelOrToken: channel,
  });
  await deliveryAreaService.ensureDeliveryShippingMethod(channelCtx);
}
```

`RequestContextService.create` is exported from `@vendure/core` and is the supported way to create a context outside a request.

### 9.6 Snapshot channel id

- `OrderDelivery.channelId = ctx.channelId` at selection time.
- This is audit data. It is not used to filter historical reads (the order already belongs to a channel).
- If an order is later moved between channels (rare), the snapshot still records where it was selected.

### 9.7 Multi-channel test matrix

| Test | Expected |
|---|---|
| Channel A has area A1; Channel B has area B1 | `activeDeliveryAreas` in A returns only A1; in B only B1 |
| Channel A customer submits B1 id | `DeliveryAreaNotFoundError`; no snapshot; no shipping line |
| Channel A admin lists areas | Only A1; B1 is invisible |
| Channel A admin updates B1 id | Not found; no mutation |
| Channel A has a delivery method; Channel B does not | A checkout works; B returns `DeliveryAreaConfigurationError` until setup runs |
| Same area name in both channels | Allowed; no unique constraint |

### 9.8 Channel risks

- The storefront uses a fixed channel token (`__default_channel__`). If the storefront is later multi-channel, the channel token must be selected per storefront instance. The API design already supports it.
- The dashboard's channel switcher changes `ctx.channelId`. The plugin must not cache channel-scoped results across requests.
- The `DeliveryArea` list query must not use a global cache without a channel key.

---

## 10. Historical snapshot strategy

### 10.1 What is snapshotted

For every order that selects an area, `OrderDelivery` stores:

- `deliveryAreaId` (original id)
- `name` (original name at selection time)
- `listPrice`, `listPriceIncludesTax`, `taxRate`, `priceWithTax`
- `channelId`
- `selectedAt`
- `frozenAt`

### 10.2 Why not public order custom fields

Vendure's Shop API exposes:

```graphql
setOrderCustomFields(input: UpdateOrderInput!): ActiveOrderResult!
```

`UpdateOrderInput` is extended at bootstrap with a `customFields` input generated from the configured public custom fields (see `addGraphQLCustomFields` in `@vendure/core/dist/api/config/graphql-custom-fields.js`). The customer can write any public order custom field through this mutation, and the mutation returns `Order | NoActiveOrderError`. Storing the snapshot in a public custom field would let a customer change the recorded area name or charge. Even a non-public field is risky because it couples the snapshot to a general-purpose update path.

A dedicated entity is not writable from the Shop API. It is the correct boundary.

### 10.3 When snapshots are written

1. **On selection** (`setOrderDeliveryArea`): write the current area name and charge. This gives the checkout a consistent display and an audit trail.
2. **On placement** (`OrderPlacedEvent`): overwrite the charge fields with the final `ShippingLine` values and set `frozenAt`. This captures promotions, tax, and any last-second recalculation.

### 10.4 Freeze semantics

- After `frozenAt` is set, the snapshot is immutable from the application's perspective.
- Admin edits to the area do not touch `OrderDelivery`.
- Area rename does not touch `OrderDelivery.name`.
- Area reprice does not touch `OrderDelivery.listPrice` / `priceWithTax`.
- Area disable/archive does not touch `OrderDelivery`.
- Area hard delete sets `OrderDelivery.deliveryArea` to null but leaves the snapshot columns intact.

### 10.5 Behavior matrix

| Event after order placed | Area name in history | Charge in history |
|---|---|---|
| Rename area | Original | Original |
| Change price | Original | Original |
| Disable area | Original | Original |
| Archive area (soft delete) | Original | Original |
| Hard delete area | Original (snapshot column) | Original |
| Change channel | Original | Original |
| Delete the order | Snapshot cascades (order is gone) | N/A |

### 10.6 Order modifications

Vendure allows modifying a placed order (adding items, refunds, etc.). Depending on the modification, `applyPriceAdjustments` may run and recalculate shipping.

- If the area still exists and is enabled, the shipping line may be recalculated to the current area price.
- If the area is disabled/archived, the checker returns `true` for non-active orders (see below), so the delivery line is preserved.
- The snapshot is not automatically re-frozen. If the order's shipping line changes after placement, the snapshot may differ from the live line. This is a known trade-off.

To keep the delivery line stable for placed orders, the checker should be:

```ts
check: async (ctx, order) => {
  const snapshot = await deliveryAreaService.getOrderDelivery(ctx, order.id);
  if (!snapshot) return false;
  if (!order.active) return true; // placed orders keep their delivery method
  return !!(await deliveryAreaService.findOneActiveInChannel(ctx, snapshot.deliveryAreaId));
}
```

And the calculator:

```ts
calculate: async (ctx, order) => {
  const snapshot = await deliveryAreaService.getOrderDelivery(ctx, order.id);
  if (!snapshot) return undefined;

  const area = await deliveryAreaService.findOneActiveInChannel(ctx, snapshot.deliveryAreaId);
  if (area) {
    return {
      price: area.price,
      priceIncludesTax: true,
      taxRate: 0,
      metadata: { deliveryAreaId: area.id, deliveryAreaName: area.name },
    };
  }

  if (!order.active) {
    return {
      price: snapshot.listPrice,
      priceIncludesTax: snapshot.listPriceIncludesTax,
      taxRate: snapshot.taxRate,
      metadata: { deliveryAreaId: snapshot.deliveryAreaId, deliveryAreaName: snapshot.name },
    };
  }

  return undefined;
}
```

This keeps placed orders stable while still enforcing availability for active carts.

### 10.7 Display

- Storefront order confirmation and account order detail: `order.deliveryArea.name` and `order.deliveryArea.priceWithTax`.
- Dashboard order detail: the `order-delivery-area` page block.
- Admin area detail: optionally show `activeOrderCount` and `lastUsedAt`, not historical order contents.

### 10.8 Data retention and privacy

- The snapshot stores an area name, not a customer address. The customer address remains in `Order.shippingAddress` under Vendure's normal retention rules.
- Do not add personally identifiable information to `OrderDelivery`.
- If a data-retention job deletes old orders, `OrderDelivery` cascades. That is acceptable because the order itself is gone.

### 10.9 Legacy orders

- Orders created before the plugin have no `OrderDelivery`.
- `order.deliveryArea` returns `null`.
- The storefront and dashboard fall back to the shipping line name/price.
- No backfill is required. A backfill would be unreliable because the original area is unknown.

---

## 11. Validation and security

### 11.1 Validation matrix

| Layer | Check | Failure |
|---|---|---|
| GraphQL | `deliveryAreaId` is an `ID` | GraphQL validation error |
| Resolver | `ctx.authorizedAsOwnerOnly` | `NoActiveOrderError` |
| Resolver | Active order exists | `NoActiveOrderError` |
| Service | Order state is `AddingItems` (or `Draft`) | `OrderModificationError` |
| Service | Area exists in `ctx.channelId` | `DeliveryAreaNotFoundError` |
| Service | Area `enabled = true` | `DeliveryAreaIneligibleError` |
| Service | Area `deletedAt IS NULL` | `DeliveryAreaIneligibleError` |
| Service | Delivery method exists | `DeliveryAreaConfigurationError` |
| Service | Snapshot write succeeds | Transaction rollback + error |
| Service | `setShippingMethod` succeeds | Return the Vendure error |
| Admin | `price` is an integer `>= 0` | `UserInputError` |
| Admin | `translations` has at least one name | `UserInputError` |
| Admin | `name` length <= 120 | `UserInputError` |
| Admin | `description` length <= 5000 | `UserInputError` |
| Admin | `sortOrder` is an integer `>= 0` | `UserInputError` |
| Admin | User has the required permission | `ForbiddenError` (Vendure) |

### 11.2 Permission matrix

| Operation | Permission |
|---|---|
| List areas | `ReadDeliveryArea` |
| View area | `ReadDeliveryArea` |
| Create area | `CreateDeliveryArea` |
| Update area | `UpdateDeliveryArea` |
| Archive area | `DeleteDeliveryArea` |
| Select area at checkout | `Permission.Owner` (own active order) |
| Read `order.deliveryArea` | Same as reading the order |

### 11.3 IDOR and cross-channel

- The only client-supplied identifier is `deliveryAreaId`.
- It is resolved through `findOneInChannel`, so a valid id from another channel is treated as not found.
- The order is resolved from the session, not from a client-supplied order id.
- The mutation does not accept `orderId`.

### 11.4 Price tampering

- The input has no price field.
- The calculator reads the area row from the database.
- The snapshot is written from the server-loaded row.
- The client cannot influence the charge except by choosing a different area, which is the intended behavior.

### 11.5 Concurrency

- Two tabs selecting different areas: last write wins; the unique `OrderDelivery.orderId` constraint prevents duplicate rows.
- Two requests racing to create the snapshot: use `repository.upsert` on `orderId` or catch the unique violation and retry.
- Two admins editing the same area: last write wins. Add `updatedAt` optimistic concurrency later if needed.
- Two processes creating the delivery method: avoided by the explicit setup step. If multi-instance deployment is added, use an advisory lock.

### 11.6 Input limits

- `name`: 120 characters.
- `description`: 5,000 characters.
- `translations`: at most the channel's available languages; reject duplicates by `languageCode`.
- `price`: integer, `>= 0`, and within the MoneyStrategy's range.
- `sortOrder`: integer, `>= 0`, `<= 1_000_000`.

### 11.7 XSS and HTML

- The storefront renders `name` and `description` as text, not HTML.
- If the admin uses a rich-text editor for `description`, sanitize on render or store plain text. The MVP should store and render plain text.
- Do not inject area names into HTML emails without escaping.

### 11.8 Audit logging

- Publish `DeliveryAreaEvent` on create/update/delete with `{ ctx, area, type }`.
- Log at `info` for admin changes and `warn` for configuration errors.
- Include `areaId`, `channelId`, and the changed fields in the log context, not the full entity.
- Do not log customer addresses.

### 11.9 Rate limiting

- `activeDeliveryAreas` is a cheap read; rely on the existing API rate limits.
- `setOrderDeliveryArea` is a write; Vendure's order mutation rate is naturally bounded by the checkout flow. If abuse is a concern, add a per-session rate limit at the reverse proxy.
- Do not add a plugin-level rate limiter unless there is evidence of abuse.

### 11.10 Secrets

- No new secrets are required.
- Do not put database credentials or courier keys in the plugin.
- If a future courier integration is added, keep its credentials in environment variables and out of the repository.

---

## 12. Error handling

### 12.1 Error taxonomy

| Error | Layer | Type | Client action |
|---|---|---|---|
| `NoActiveOrderError` | Shop resolver | Vendure built-in | Restart checkout / refresh |
| `OrderModificationError` | Shop service | Vendure built-in | Refresh; the order is no longer editable |
| `DeliveryAreaNotFoundError` | Shop service | Custom `ErrorResult` | Refresh the area list |
| `DeliveryAreaIneligibleError` | Shop service | Custom `ErrorResult` | Refresh the area list; show the reason |
| `DeliveryAreaConfigurationError` | Shop service | Custom `ErrorResult` | Contact support; admin repairs the method |
| `IneligibleShippingMethodError` | Vendure | Built-in | Should not occur if validation is correct; log and show a generic error |
| `UserInputError` | Admin service | Vendure built-in | Show the validation message in the form |
| `ForbiddenError` | Vendure | Built-in | Show a permission message |
| `EntityNotFoundError` | Admin service | Vendure built-in | Redirect to the list |

### 12.2 GraphQL union results

- The Shop mutation returns a union, so the client must switch on `__typename`.
- The Admin mutations return the entity directly and throw `UserInputError` for validation failures. This is simpler for the dashboard and matches Vendure's admin conventions.
- If the Admin API later needs typed errors, add a union without breaking the existing shape.

### 12.3 Storefront mapping

```ts
switch (payload.__typename) {
  case 'Order':
    return { success: true };
  case 'NoActiveOrderError':
    return { success: false, message: t('errors.noActiveOrder') };
  case 'OrderModificationError':
    return { success: false, message: t('errors.orderNotEditable') };
  case 'DeliveryAreaNotFoundError':
    return { success: false, message: t('errors.deliveryAreaNotFound') };
  case 'DeliveryAreaIneligibleError':
    return { success: false, message: payload.reason ?? t('errors.deliveryAreaUnavailable') };
  case 'DeliveryAreaConfigurationError':
    return { success: false, message: t('errors.deliveryAreaMisconfigured') };
  case 'IneligibleShippingMethodError':
    return { success: false, message: t('errors.deliveryAreaUnavailable') };
  default:
    return { success: false, message: t('errors.unknown') };
}
```

Do not show raw server messages to customers. Map them to localized copy.

### 12.4 Admin mapping

- Show the `UserInputError` message in a toast or inline form error.
- For `ForbiddenError`, show "You do not have permission to do this."
- For `EntityNotFoundError`, navigate back to the list.
- For network errors, show a retry action.

### 12.5 Logging and observability

- Log configuration errors at `error` with `channelId` and `methodCode`.
- Log selection failures at `warn` with `orderId`, `areaId`, and `reason`.
- Do not log full order payloads.
- Add a metric or counter for `DeliveryAreaConfigurationError` so a missing method is noticed quickly.

### 12.6 Idempotency

- `setOrderDeliveryArea` is naturally idempotent for the same area: it upserts the same snapshot and re-applies the same method.
- `ensureDeliveryShippingMethod` is idempotent: it checks for the code before creating.
- `deleteDeliveryArea` is idempotent: archiving an already archived area returns success.

### 12.7 Transaction boundaries

- `setOrderDeliveryArea`: one transaction covering snapshot write + shipping method application. If shipping fails, the snapshot rolls back.
- `createDeliveryArea` / `updateDeliveryArea`: one transaction covering the entity + translations + channel assignment.
- `deleteDeliveryArea`: one transaction for the soft delete.
- `OrderPlacedEvent` subscriber: Vendure's transition is already wrapped in a transaction (`OrderService.transitionToState` uses `connection.withTransaction`). The subscriber joins it. If freezing fails, the transition rolls back; log and decide whether that is acceptable. If not, catch the error inside the subscriber and log it without failing the order. The plan recommends catching and logging, because a snapshot freeze failure should not block a paid order.

### 12.8 Failure modes

| Failure | User impact | Recovery |
|---|---|---|
| Delivery method missing | Checkout cannot apply a charge | Admin repair action; re-run setup |
| Area disabled mid-checkout | Delivery step becomes incomplete | Reselect an active area |
| Area archived mid-checkout | Same | Reselect |
| Snapshot write fails | Mutation fails; order unchanged | Retry |
| Shipping method application fails | Mutation fails; snapshot rolled back | Retry; check logs |
| Freeze on placement fails | Order placed; snapshot keeps selection-time values | Log; optional reconciliation job |
| Currency mismatch | Charge is numerically wrong | Restrict to one currency or implement per-currency prices |
| Database unavailable | Generic error | Existing Vendure behavior |

---

## 13. Testing strategy

### 13.1 Current state

- No test framework is installed under `apps/`.
- `@vendure/testing` is not in `package.json`.
- There are no existing tests to extend.

### 13.2 Proposed test infrastructure

Add to `apps/server` (dev dependencies):

- `@vendure/testing@3.7.1`
- `vitest` (or Jest, matching the team's preference)
- `@vendure/testing`'s `createTestEnvironment` for integration tests against a real Vendure instance and a test database.

Add scripts:

```json
{
  "test": "vitest run",
  "test:watch": "vitest"
}
```

Do not add these dependencies in this plan-only task; add them in Phase 5.

### 13.3 Unit tests

| Area | Test |
|---|---|
| `DeliveryAreaService.create` | Valid input creates area + translations + channel assignment |
| `DeliveryAreaService.create` | Negative price rejected |
| `DeliveryAreaService.create` | Missing translation name rejected |
| `DeliveryAreaService.update` | Renames and reprices without touching other fields |
| `DeliveryAreaService.softDelete` | Sets `deletedAt`, leaves row |
| `DeliveryAreaService.findAll` | Excludes archived by default; includes with `includeArchived` |
| `DeliveryAreaService.findOneActiveInChannel` | Returns undefined for disabled, archived, or other-channel areas |
| `deliveryAreaEligibilityChecker` | False without snapshot; false for inactive area; true for active area; true for placed order with snapshot |
| `deliveryAreaCalculator` | Returns area price for active area; returns snapshot price for placed order with archived area; returns undefined without snapshot |
| `ensureDeliveryShippingMethod` | Creates once; second call is a no-op |
| Input validation | Price, name length, sort order, duplicate language codes |

### 13.4 Integration tests (Vendure test server)

| Scenario | Assertion |
|---|---|
| Admin creates area | `deliveryAreas` returns it; `activeDeliveryAreas` returns it |
| Admin disables area | `activeDeliveryAreas` no longer returns it |
| Admin archives area | `deliveryAreas` excludes it by default; `includeArchived` includes it |
| Shop selects active area | `order.shippingWithTax === area.price`; `order.deliveryArea.name === area.name` |
| Shop selects disabled area | `DeliveryAreaIneligibleError`; order unchanged |
| Shop selects archived area | `DeliveryAreaNotFoundError` or `DeliveryAreaIneligibleError` (define one) |
| Shop selects cross-channel area | `DeliveryAreaNotFoundError` |
| Shop selects area without a delivery method | `DeliveryAreaConfigurationError` |
| Order transitions to `ArrangingPayment` after selection | Succeeds |
| Order transitions without selection | `OrderStateTransitionError` |
| Customer calls `setOrderShippingMethod` directly | `IneligibleShippingMethodError` |
| Customer calls `setOrderCustomFields` | Does not change `OrderDelivery` |
| Rename area after placement | `order.deliveryArea.name` unchanged |
| Reprice area after placement | `order.deliveryArea.priceWithTax` unchanged |
| Disable area after placement | `order.deliveryArea` still resolves |
| Archive area after placement | `order.deliveryArea` still resolves |
| Two channels with different areas | Each channel sees only its own |
| Currency switch | Documented behavior (currently a known limitation) |

### 13.5 End-to-end tests

If the team adds Playwright or Cypress:

1. Admin logs in, creates an area, sets a charge, enables it.
2. Storefront guest checkout: contact → address → select area → payment → place order.
3. Confirmation shows the area name and charge.
4. Admin renames and reprices the area.
5. Account order detail still shows the original name and charge.
6. Admin disables the area; a new checkout does not list it.

### 13.6 Manual QA matrix

| # | Steps | Expected |
|---|---|---|
| M1 | Create area with name/description/charge | Appears in admin list |
| M2 | Edit name and charge | List and detail update |
| M3 | Disable area | Disappears from checkout |
| M4 | Re-enable area | Reappears |
| M5 | Archive area | Disappears from default list and checkout |
| M6 | Search by partial name | Filtered list |
| M7 | Filter by enabled | Correct subset |
| M8 | Checkout with one area | Preselected; charge shown |
| M9 | Checkout with multiple areas | Radio list; charge per area |
| M10 | Change area selection | Order total updates |
| M11 | Place order | Confirmation shows area + charge |
| M12 | Rename area after order | Order history unchanged |
| M13 | Reprice area after order | Order history unchanged |
| M14 | Disable area after order | Order history unchanged |
| M15 | Archive area after order | Order history unchanged |
| M16 | Try to pay without selecting an area | Blocked |
| M17 | Two channels | No cross-channel leakage |

### 13.7 Test data

- Use `@vendure/testing`'s `populate` with a minimal dataset.
- Create two channels, two areas per channel, one disabled, one archived.
- Create one order per scenario.
- Clean up the test database between suites.

### 13.8 CI

- Run unit tests on every push.
- Run integration tests against a disposable Postgres service.
- Run the TypeScript build (`vendure build server`) to catch schema/type errors.
- Do not run the full E2E suite on every push if it is slow; run it on PRs targeting main.

### 13.9 Acceptance checks per phase

Each roadmap phase in §14 includes its own acceptance check. A phase is not complete until its check passes.

---

## 14. Roadmap

Estimates are relative: **S** < 1 day, **M** 1–3 days, **L** 3–5 days. They assume one engineer familiar with Vendure.

### Phase 0 — Groundwork (S)

**Deliverables**

- Confirm the `.graphql` import strategy for `apps/server`.
- Add the plugin skeleton and register it in `vendure-config.ts`.
- Add the `DeliveryArea`, `DeliveryAreaTranslation`, and `OrderDelivery` entities.
- Add `DeliveryAreaService` with empty CRUD stubs.
- Add the CRUD permission definition.
- Confirm the dashboard discovers the plugin (empty extension).

**Acceptance**

- Server boots.
- Tables are created by `synchronize`.
- Dashboard loads without errors.
- `ReadDeliveryArea` appears in the role permission list.

**Risks**

- `.graphql` loader not configured. Mitigation: use `gql` template strings in `.ts` files.
- Entity name conflict. Mitigation: prefix with `Delivery`/`OrderDelivery`, not generic names.

### Phase 1 — Backend domain and Admin API (M)

**Deliverables**

- Full `DeliveryAreaService` CRUD with validation, channel scoping, soft delete, translation handling.
- Admin GraphQL schema and resolver.
- `ensureDeliveryShippingMethod` service method and setup script.
- `DeliveryAreaEvent`.
- Admin API integration tests.

**Acceptance**

- Admin can create/list/update/archive areas via GraphQL.
- Channel isolation tests pass.
- Validation tests pass.
- The delivery shipping method is created exactly once per channel.

### Phase 2 — Shipping checker and calculator (M)

**Deliverables**

- `deliveryAreaEligibilityChecker`.
- `deliveryAreaCalculator`.
- Registration in `config.shippingOptions`.
- Order snapshot upsert and freeze subscriber.
- Tests for checker/calculator/snapshot.

**Acceptance**

- Selecting an area applies the shipping line with the correct price.
- Disabling an area removes the line on recalculation.
- A placed order keeps its snapshot after area mutations.
- Direct `setOrderShippingMethod` is rejected without a snapshot.

### Phase 3 — Shop API and storefront (M/L)

**Deliverables**

- Shop schema: `activeDeliveryAreas`, `setOrderDeliveryArea`, `Order.deliveryArea`.
- Storefront query, mutation, action, provider, delivery step, review step.
- Order confirmation and account order detail display.
- i18n copy.

**Acceptance**

- Guest and logged-in checkout both work.
- The delivery step lists only active areas.
- The charge updates on selection.
- Payment is blocked without a selection.
- No courier/city/zone/provider UI appears.

### Phase 4 — Dashboard admin UI (M/L)

**Deliverables**

- `defineDashboardExtension` with routes, nav item, and order detail block.
- `ListPage` with search, filter, enable toggle, archive.
- Custom detail page with `MoneyInput`, translations, and validation.
- `order-delivery-area` page block.
- Permission gating.

**Acceptance**

- Merchant can complete the full admin workflow without GraphiQL.
- Archived areas are visible only via the archived filter.
- The order detail block shows the snapshot.

### Phase 5 — Hardening and tests (M)

**Deliverables**

- Unit + integration test suite.
- Error mapping and logging.
- Storefront revalidation on `DeliveryAreaEvent` (optional).
- Documentation for setup and operations.
- Load/performance check for `activeDeliveryAreas` and the checker/calculator queries.

**Acceptance**

- All tests pass.
- No N+1 in the admin list.
- Configuration errors are observable.

### Phase 6 — Production readiness (M)

**Deliverables**

- Migration for the new entities.
- `synchronize: false` plan and baseline migration.
- Deployment runbook: run setup script, verify delivery method, smoke test.
- Rollback plan: disable the feature by removing the plugin or hiding the nav item; data remains.

**Acceptance**

- Staging deploy succeeds from a clean database.
- Migration is reversible or has a documented rollback.
- Smoke test passes.

### Suggested sequencing

```
Phase 0 → Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5 → Phase 6
                              ↘ Phase 4 can start after Phase 1
```

Phase 3 depends on Phase 2 (the mutation applies the shipping method). Phase 4 depends on Phase 1 (Admin API) but not on Phase 3.

---

## 15. Open questions and risks

| # | Question / risk | Impact | Recommendation | Owner |
|---|---|---|---|---|
| Q1 | Is the literal path **Settings → Shipping → Delivery Areas** required, or is **Settings → Delivery Areas** next to **Shipping Methods** acceptable? | Cosmetic | Start with the flat Settings item; add a custom `Shipping` nav section only if required | Product |
| Q2 | Does the channel have multiple currencies enabled? | The single-price MVP would be wrong for non-default currencies | Check the channel config before Phase 3; if multi-currency, implement `DeliveryAreaPrice` or restrict checkout to the default currency | Product + Eng |
| Q3 | Should delivery be taxed? | Affects the calculator and snapshot | MVP: tax-inclusive, 0% tax. Add a tax rate only if the merchant requires it | Product |
| Q4 | Should duplicate area names within a channel be blocked? | Merchant confusion | Warn, do not block | Product |
| Q5 | Should archived areas be restorable? | Admin UX | Not in MVP; add a restore mutation later | Product |
| Q6 | Should the delivery method be auto-created or explicitly set up? | Operational complexity | Explicit setup + repair action; avoids server/worker races | Eng |
| Q7 | What happens to an in-flight cart when its area is disabled? | Customer friction | Force reselection; this is the safe behavior | Product |
| Q8 | Should the storefront show the area name on the order confirmation email? | Email template change | Optional; the order data is available | Product |
| Q9 | Should `activeDeliveryAreas` be cached? | Performance | No cache initially; the checkout is dynamic. Add tag-based revalidation later if needed | Eng |
| Q10 | Should the admin list show `activeOrderCount`? | Extra query cost | Detail-only in MVP; add to list only if cheap | Eng |
| Q11 | How should legacy orders without a snapshot be displayed? | Historical consistency | Fall back to the shipping line name/price; no backfill | Eng |
| Q12 | Is a hard delete ever required? | Data retention | No; soft delete only. If required, add a separate admin tool with explicit confirmation | Product |
| R1 | `synchronize: true` in production | Schema drift / data loss risk | Turn off before production; generate migrations (Phase 6) | Eng |
| R2 | Multi-currency pricing | Wrong charges | See Q2 | Product + Eng |
| R3 | Server/worker duplicate delivery method | Duplicate shipping options | Explicit setup; advisory lock if multi-instance | Eng |
| R4 | Order modifications after placement | Snapshot may diverge from the live shipping line | Document; keep the checker permissive for placed orders | Eng |
| R5 | Promotions on shipping lines | Charge may be discounted | Snapshot the final line at placement | Eng |
| R6 | `.graphql` import support | Build failure | Confirm loader or use `gql` template strings | Eng |
| R7 | Dashboard block location id | Block may not render | Read the real `blockId` in developer mode before implementing | Eng |
| R8 | No test infrastructure | Regressions | Add `@vendure/testing` + Vitest in Phase 5, or earlier if preferred | Eng |
| R9 | Area price changes during checkout | Customer sees a different price than earlier | Recalculate on every change; the final price is shown at review | Product |
| R10 | The storefront uses a fixed channel token | Multi-storefront future | The API is channel-safe; the storefront must select the token per instance | Eng |
| R11 | Other shipping methods in the same channel can be substituted when a delivery area becomes ineligible | Wrong delivery line after a disable/archive | Keep the delivery method as the only checkout method, or guard other checkers (see §6.7) | Eng |

---

## Appendix A — File tree

```
apps/server/src/plugins/delivery-area/
├── delivery-area.plugin.ts
├── constants.ts
├── permissions.ts
├── entities/
│   ├── delivery-area.entity.ts
│   ├── delivery-area-translation.entity.ts
│   └── order-delivery.entity.ts
├── services/
│   └── delivery-area.service.ts
├── config/
│   ├── delivery-area-eligibility-checker.ts
│   └── delivery-area-calculator.ts
├── events/
│   └── delivery-area.event.ts
├── subscribers/
│   └── order-delivery-snapshot.subscriber.ts
├── api/
│   ├── admin/
│   │   ├── delivery-area-admin.resolver.ts
│   │   └── delivery-area-admin.schema.graphql
│   └── shop/
│       ├── delivery-area-shop.resolver.ts
│       ├── delivery-area-shop.schema.graphql
│       └── order-delivery-entity.resolver.ts
├── dashboard/
│   ├── index.tsx
│   ├── graphql.ts
│   ├── delivery-areas-list.tsx
│   ├── delivery-area-detail.tsx
│   └── order-delivery-block.tsx
└── setup/
    └── ensure-delivery-shipping-method.ts

apps/storefront/src/
├── lib/vendure/
│   ├── queries.ts          # add GetActiveDeliveryAreasQuery
│   └── mutations.ts        # add SetOrderDeliveryAreaMutation
└── app/[locale]/
    ├── checkout/
    │   ├── page.tsx
    │   ├── checkout-provider.tsx
    │   ├── checkout-flow.tsx
    │   ├── actions.ts
    │   ├── types.ts
    │   ├── order-summary.tsx
    │   └── steps/
    │       ├── delivery-step.tsx
    │       └── review-step.tsx
    ├── order-confirmation/[code]/order-confirmation.tsx
    └── account/orders/[code]/order-detail.tsx
```

---

## Appendix B — Full GraphQL SDL

### Admin

```graphql
type DeliveryArea implements Node {
  id: ID!
  createdAt: DateTime!
  updatedAt: DateTime!
  name: String!
  description: String!
  price: Money!
  priceWithTax: Money!
  enabled: Boolean!
  sortOrder: Int!
  deletedAt: DateTime
  isAvailable: Boolean!
  activeOrderCount: Int!
  translations: [DeliveryAreaTranslation!]!
}

type DeliveryAreaTranslation {
  id: ID!
  createdAt: DateTime!
  updatedAt: DateTime!
  languageCode: LanguageCode!
  name: String!
  description: String!
}

type DeliveryAreaList implements PaginatedList {
  items: [DeliveryArea!]!
  totalItems: Int!
}

input DeliveryAreaListOptions

input DeliveryAreaTranslationInput {
  id: ID
  languageCode: LanguageCode!
  name: String!
  description: String
}

input CreateDeliveryAreaInput {
  enabled: Boolean
  price: Money!
  sortOrder: Int
  translations: [DeliveryAreaTranslationInput!]!
}

input UpdateDeliveryAreaInput {
  id: ID!
  enabled: Boolean
  price: Money
  sortOrder: Int
  translations: [DeliveryAreaTranslationInput!]
}

extend type Query {
  deliveryAreas(options: DeliveryAreaListOptions, includeArchived: Boolean): DeliveryAreaList!
  deliveryArea(id: ID!): DeliveryArea
}

extend type Mutation {
  createDeliveryArea(input: CreateDeliveryAreaInput!): DeliveryArea!
  updateDeliveryArea(input: UpdateDeliveryAreaInput!): DeliveryArea!
  deleteDeliveryArea(id: ID!): DeletionResponse!
}

type DeliveryAreaSnapshot {
  deliveryAreaId: ID
  name: String!
  price: Money!
  priceWithTax: Money!
  selectedAt: DateTime!
  frozenAt: DateTime
}

extend type Order {
  deliveryArea: DeliveryAreaSnapshot
}
```

### Shop

```graphql
type DeliveryAreaQuote {
  id: ID!
  name: String!
  description: String!
  price: Money!
  priceWithTax: Money!
}

type DeliveryAreaSnapshot {
  deliveryAreaId: ID
  name: String!
  price: Money!
  priceWithTax: Money!
  selectedAt: DateTime!
  frozenAt: DateTime
}

type DeliveryAreaNotFoundError implements ErrorResult {
  errorCode: ErrorCode!
  message: String!
}

type DeliveryAreaIneligibleError implements ErrorResult {
  errorCode: ErrorCode!
  message: String!
  reason: String
}

type DeliveryAreaConfigurationError implements ErrorResult {
  errorCode: ErrorCode!
  message: String!
}

input SetOrderDeliveryAreaInput {
  deliveryAreaId: ID!
}

union SetOrderDeliveryAreaResult =
    Order
  | DeliveryAreaNotFoundError
  | DeliveryAreaIneligibleError
  | DeliveryAreaConfigurationError
  | NoActiveOrderError
  | OrderModificationError
  | IneligibleShippingMethodError

extend type Query {
  activeDeliveryAreas: [DeliveryAreaQuote!]!
}

extend type Mutation {
  setOrderDeliveryArea(input: SetOrderDeliveryAreaInput!): SetOrderDeliveryAreaResult!
}

extend type Order {
  deliveryArea: DeliveryAreaSnapshot
}
```

---

## Appendix C — Configuration diff sketch

`apps/server/src/vendure-config.ts` (illustrative, not applied):

```diff
 import { StorefrontRevalidatePlugin } from "./plugins/storefront-revalidate.plugin";
+import { DeliveryAreaPlugin } from "./plugins/delivery-area/delivery-area.plugin";

 export const config: VendureConfig = {
   // ...
   plugins: [
     // ...
     StorefrontRevalidatePlugin,
+    DeliveryAreaPlugin,
   ],
 };
```

The plugin's `configuration` hook appends the checker, calculator, and permissions. No other config changes are required.

---

## Appendix D — Dashboard component skeletons

### `dashboard/index.tsx`

```tsx
import { defineDashboardExtension } from '@vendure/dashboard';
import { DeliveryAreasList } from './delivery-areas-list';
import { DeliveryAreaDetail } from './delivery-area-detail';
import { OrderDeliveryBlock } from './order-delivery-block';

defineDashboardExtension({
  routes: [
    {
      path: '/delivery-areas',
      component: route => <DeliveryAreasList route={route} />,
      navMenuItem: {
        sectionId: 'settings',
        title: 'Delivery Areas',
        url: '/delivery-areas',
        order: 650,
        requiresPermission: ['ReadDeliveryArea'],
      },
    },
    {
      path: '/delivery-areas/$id',
      component: route => <DeliveryAreaDetail route={route} />,
    },
  ],
  pageBlocks: [
    {
      id: 'order-delivery-area',
      title: 'Delivery Area',
      location: {
        pageId: 'order-detail',
        position: { blockId: 'customer', order: 'after' },
        column: 'side',
      },
      component: OrderDeliveryBlock,
      requiresPermission: ['ReadOrder'],
    },
  ],
  detailForms: [
    {
      pageId: 'order-detail',
      extendDetailDocument: `
        query {
          order {
            deliveryArea {
              deliveryAreaId
              name
              price
              priceWithTax
              selectedAt
              frozenAt
            }
          }
        }
      `,
    },
  ],
});
```

The extension document must be an **operation** whose first top-level field matches the base detail query's top-level field (`order`). `extendDocument` merges by field name (see `mergeDocuments` in `@vendure/dashboard/src/lib/framework/document-extension/extend-document.ts`); a bare fragment is not merged into the operation and would not extend the query.

The `blockId` in `pageBlocks.location.position` must be read from the real dashboard in developer mode. In `@vendure/dashboard@3.7.1`, `order-detail-shared.tsx` renders side-column blocks `state`, `customer`, and `fulfillment-details`; `customer` is used above because it exists. The value is still illustrative and should be re-checked against the running dashboard.

### `dashboard/delivery-areas-list.tsx`

```tsx
import { ActionBarItem, Button, DetailPageButton, ListPage } from '@vendure/dashboard';
import { Link } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { deliveryAreaListDocument } from './graphql';

export function DeliveryAreasList({ route }: { route: any }) {
  return (
    <ListPage
      pageId="delivery-area-list"
      route={route}
      title="Delivery Areas"
      listQuery={deliveryAreaListDocument}
      defaultVisibility={{ name: true, price: true, enabled: true, isAvailable: true, sortOrder: true }}
      onSearchTermChange={term => ({ name: { contains: term } })}
      customizeColumns={{
        name: {
          cell: ({ row }) => <DetailPageButton id={row.original.id} label={row.original.name} />,
        },
      }}
    >
      <ActionBarItem itemId="create-button" requiresPermission={['CreateDeliveryArea']}>
        <Button render={<Link to="./new" />}>
          <PlusIcon className="mr-2 h-4 w-4" />
          New Delivery Area
        </Button>
      </ActionBarItem>
    </ListPage>
  );
}
```

### `dashboard/delivery-area-detail.tsx`

Use the same structure as `shipping-methods_.$id.tsx`:

- `detailPageRouteLoader` with `queryDocument`, `createDocument`, `updateDocument`.
- `useDetailPage`.
- `Page`, `PageTitle`, `PageActionBar`, `PageBlock`, `DetailFormGrid`.
- `FormFieldWrapper` for `price` with `MoneyInput`, `enabled`, `sortOrder`.
- `TranslatableFormFieldWrapper` for `name` and `description`.
- `toast.success` / `toast.error`.

The exact code is a near-copy of the shipping method detail page with different fields, so it is not repeated here.

---

## Appendix E — Acceptance checklist

### Backend

- [ ] `DeliveryArea`, `DeliveryAreaTranslation`, `OrderDelivery` tables exist.
- [ ] CRUD permissions are registered and enforced.
- [ ] Admin CRUD works and is channel-scoped.
- [ ] `activeDeliveryAreas` returns only active, non-archived areas in the current channel.
- [ ] `setOrderDeliveryArea` validates the area and applies the delivery method.
- [ ] `order.shippingWithTax` equals the area charge.
- [ ] `Order.deliveryArea` returns the snapshot.
- [ ] Snapshot is frozen on `OrderPlacedEvent`.
- [ ] Rename/reprice/disable/archive do not change historical snapshots.
- [ ] Cross-channel ids are rejected.
- [ ] Direct `setOrderShippingMethod` without a snapshot is rejected.
- [ ] Payment is blocked without a delivery area.
- [ ] Configuration errors are logged and observable.

### Admin UI

- [ ] Settings → Delivery Areas is visible with `ReadDeliveryArea`.
- [ ] List shows name, charge, enabled, availability, sort order.
- [ ] Search by name works.
- [ ] Filter by enabled/archived works.
- [ ] Create form validates and saves.
- [ ] Edit form loads and saves.
- [ ] Enable/disable works.
- [ ] Archive works and hides the area.
- [ ] Archived areas are read-only.
- [ ] Order detail block shows the snapshot.

### Storefront

- [ ] Delivery step lists only active areas.
- [ ] Area name, description, and charge are shown.
- [ ] Selecting an area updates the order total.
- [ ] Changing the area updates the total.
- [ ] Payment is blocked without a selection.
- [ ] Review shows the area name and charge.
- [ ] Confirmation shows the area name and charge.
- [ ] Account order detail shows the historical area name and charge.
- [ ] No courier/city/zone/provider UI appears.
- [ ] Disabled/archived areas do not appear in new checkouts.

### Operations

- [ ] Setup script creates the delivery method once per channel.
- [ ] A repair action exists for a missing method.
- [ ] Migration plan is documented.
- [ ] Rollback plan is documented.
- [ ] Smoke test passes on staging.

---

*End of plan.*

---

## Uninstall

The delivery-area feature can be removed without a data-loss checkout fallback.

### Shipping method removal

- Run `npm run delivery-method:remove -w server` before removing the plugin to soft-delete the hidden
  `delivery-area-shipping` method in every channel.
- The standalone script at
  `apps/server/src/plugins/delivery-area/setup/remove-delivery-shipping-method.ts` finds methods by
  code in `ctx.channelId`, soft-deletes any matches, and is safe to rerun.
- `ensure-delivery-shipping-method.ts` and `npm run delivery-method:ensure -w server` repair or create
  exactly one method per channel. Neither setup nor removal is performed during bootstrap or checkout.

### Storefront rollback

The storefront delivery-area flow is intentionally kept in a separate commit sequence from unrelated
checkout changes. To restore the old `shippingMethods`-based checkout, revert the storefront commits
listed in the implementation summary together, in reverse order. Do not revert the backend plugin,
migration, or server configuration unless the entire feature is being removed.

After restoring the old checkout, remove `DeliveryAreaPlugin` from `vendure-config.ts` and run the
shipping-method removal script. `DeliveryArea`, `DeliveryAreaTranslation`, `DeliveryAreaPrice`,
and `OrderDelivery` data remain unless a separate, explicit migration/redata-retention action
removes it. This preserves the rollback accuracy of the existing Phase 6 “disable the feature”
instruction.
