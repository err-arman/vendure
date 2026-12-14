import {
  formatReleaseDate,
  readPreOrderFields,
  resolvePreOrder,
  type PreOrderInfo,
} from '@/lib/preorder';
import { query } from './api';
import { GetProductPreOrderQuery } from './queries';

export type PreOrderInfoMap = Record<string, PreOrderInfo>;

const MAX_IDS_PER_QUERY = 100;

/**
 * Loads the pre-order custom fields for a list of product IDs.
 *
 * The search API returns `productId` but not custom fields, so listing pages
 * pass the IDs from their search results here. A single `now` is reused for
 * the whole batch, and IDs are chunked to keep the `products` query bounded.
 *
 * The release date label is formatted here, on the server, so product cards
 * show the same text during SSR and after hydration regardless of the
 * browser's timezone. It uses a compact style because cards are narrow.
 */
export async function getPreOrderInfoByProductIds(
  productIds: Array<string | null | undefined>,
  options?: { languageCode?: string; currencyCode?: string },
): Promise<PreOrderInfoMap> {
  const uniqueIds = [
    ...new Set(
      productIds.filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  ];

  if (uniqueIds.length === 0) {
    return {};
  }

  const now = new Date();
  const languageCode = options?.languageCode ?? 'en';
  const result: PreOrderInfoMap = {};

  for (let index = 0; index < uniqueIds.length; index += MAX_IDS_PER_QUERY) {
    const ids = uniqueIds.slice(index, index + MAX_IDS_PER_QUERY);
    const { data } = await query(
      GetProductPreOrderQuery,
      { ids, take: ids.length },
      options,
    );

    for (const product of data.products.items) {
      const info = resolvePreOrder(
        readPreOrderFields(product.customFields),
        now,
      );
      result[product.id] = {
        ...info,
        releaseDateLabel: info.isPreOrder
          ? formatReleaseDate(info.releaseDate, languageCode, 'medium')
          : null,
      };
    }
  }

  return result;
}
