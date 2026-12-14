/**
 * Pre-order state derived from the Product custom fields:
 * `isPreOrder`, `releaseDate`, `preOrderStartDate`, `preOrderEndDate`.
 *
 * The comparisons are done against a single `now` instant (epoch ms), so the
 * caller's timezone never changes the result. The storefront resolves this on
 * the server and passes the result down as plain data.
 */

export type PreOrderPhase =
  | 'none'
  | 'coming-soon'
  | 'open'
  | 'ended'
  | 'released';

export interface ProductPreOrderFields {
  isPreOrder?: boolean | null;
  releaseDate?: string | null;
  preOrderStartDate?: string | null;
  preOrderEndDate?: string | null;
}

export interface PreOrderInfo {
  /** The merchant flagged the product as a pre-order. */
  isPreOrder: boolean;
  phase: PreOrderPhase;
  /** The pre-order window is open and the product can be pre-ordered. */
  canPreOrder: boolean;
  /** The product should be purchased normally (released or not a pre-order). */
  canPurchase: boolean;
  /** Show the listing badge ("Pre-order" / "Coming Soon"). */
  isUpcoming: boolean;
  releaseDate: string | null;
  /**
   * Release date already formatted for display. Filled by the server-side
   * enrichment helper so listing cards render the same text on the server and
   * after hydration (no timezone drift).
   */
  releaseDateLabel?: string | null;
  preOrderStartDate: string | null;
  preOrderEndDate: string | null;
}

const NONE: PreOrderInfo = {
  isPreOrder: false,
  phase: 'none',
  canPreOrder: false,
  canPurchase: true,
  isUpcoming: false,
  releaseDate: null,
  preOrderStartDate: null,
  preOrderEndDate: null,
};

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function readDate(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Safely reads the four custom fields from an unknown GraphQL `customFields`
 * payload. Missing fields, nulls and malformed date strings are treated as
 * absent instead of throwing.
 */
export function readPreOrderFields(
  customFields: unknown,
): ProductPreOrderFields {
  if (!customFields || typeof customFields !== 'object') {
    return { isPreOrder: false };
  }

  const fields = customFields as Record<string, unknown>;
  return {
    isPreOrder: fields.isPreOrder === true,
    releaseDate: readDate(fields.releaseDate),
    preOrderStartDate: readDate(fields.preOrderStartDate),
    preOrderEndDate: readDate(fields.preOrderEndDate),
  };
}

/**
 * Resolves the current phase of a product.
 *
 * Order of precedence:
 * 1. Not a pre-order -> `none` (normal purchase).
 * 2. Release date reached -> `released` (normal purchase).
 * 3. Before the pre-order start date -> `coming-soon` (not purchasable).
 * 4. After the pre-order end date -> `ended` (not purchasable).
 * 5. Otherwise -> `open` (pre-order allowed).
 *
 * `now` defaults to the current instant but can be supplied for deterministic
 * tests or callers that want to reuse one instant across a batch.
 */
export function resolvePreOrder(
  fields: ProductPreOrderFields,
  now: Date = new Date(),
): PreOrderInfo {
  if (fields.isPreOrder !== true) {
    return NONE;
  }

  const nowMs = now.getTime();
  const startMs = parseTimestamp(fields.preOrderStartDate);
  const endMs = parseTimestamp(fields.preOrderEndDate);
  const releaseMs = parseTimestamp(fields.releaseDate);

  const base: PreOrderInfo = {
    isPreOrder: true,
    phase: 'open',
    canPreOrder: true,
    canPurchase: false,
    isUpcoming: true,
    releaseDate: fields.releaseDate ?? null,
    preOrderStartDate: fields.preOrderStartDate ?? null,
    preOrderEndDate: fields.preOrderEndDate ?? null,
  };

  if (releaseMs !== null && nowMs >= releaseMs) {
    return {
      ...base,
      phase: 'released',
      canPreOrder: false,
      canPurchase: true,
      isUpcoming: false,
    };
  }

  if (startMs !== null && nowMs < startMs) {
    return {
      ...base,
      phase: 'coming-soon',
      canPreOrder: false,
      canPurchase: false,
    };
  }

  if (endMs !== null && nowMs > endMs) {
    return {
      ...base,
      phase: 'ended',
      canPreOrder: false,
      canPurchase: false,
      isUpcoming: false,
    };
  }

  return base;
}

/**
 * Formats the release date for display. This is intended to run on the server
 * so the rendered markup is stable; the runtime timezone is used consistently
 * for a given deployment.
 */
export function formatReleaseDate(
  value: string | null | undefined,
  locale: string,
  dateStyle: 'long' | 'medium' = 'long',
): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
