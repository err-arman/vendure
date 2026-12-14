import { readFragment, type FragmentOf } from '@/graphql';
import { ProductCardFragment } from './fragments';

export type ProductCardItem = FragmentOf<typeof ProductCardFragment>;

/**
 * Search results carry the `ProductCard` fragment ref; unwrap it when a
 * consumer only needs the product ID (e.g. to fetch pre-order custom fields).
 */
export function getProductCardId(item: ProductCardItem): string {
  return readFragment(ProductCardFragment, item).productId;
}
