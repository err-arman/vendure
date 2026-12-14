import type {ResultOf} from '@/graphql';
import {ProductGridClient} from './product-grid-client';
import {SearchProductsQuery} from "@/lib/vendure/queries";
import {getRouteLocale} from '@/i18n/server';
import {getTranslations} from 'next-intl/server';
import type {LoadMoreQuery} from '@/app/api/products/page/route';
import {getPreOrderInfoByProductIds} from '@/lib/vendure/preorder';
import {getProductCardId} from '@/lib/vendure/product-card';
import type {PreOrderInfo} from '@/lib/preorder';

interface ProductGridProps {
    productDataPromise: Promise<{
        data: ResultOf<typeof SearchProductsQuery>;
        token?: string;
    }>;
    loadMoreQuery: LoadMoreQuery;
}

export async function ProductGrid({productDataPromise, loadMoreQuery}: ProductGridProps) {
    const locale = await getRouteLocale();
    const t = await getTranslations({locale, namespace: 'Product'});
    const result = await productDataPromise;

    const searchResult = result.data.search;

    if (!searchResult.items.length) {
        return (
            <div className="text-center py-12">
                <p className="text-muted-foreground">{t('noProductsFound')}</p>
            </div>
        );
    }

    // SearchResult does not include custom fields, so the listing enriches the
    // visible cards with pre-order state before handing them to the client.
    const preOrderByProductId = await getPreOrderInfoByProductIds(
        searchResult.items.map((item) => getProductCardId(item)),
        {languageCode: locale, currencyCode: loadMoreQuery.currencyCode},
    ).catch((): Record<string, PreOrderInfo> => ({}));

    return (
        <ProductGridClient
            items={searchResult.items}
            totalItems={searchResult.totalItems}
            query={loadMoreQuery}
            preOrderByProductId={preOrderByProductId}
        />
    );
}
