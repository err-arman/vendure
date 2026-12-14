import { LanguageCode } from '@vendure/common/lib/generated-types';
import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { OrderPreOrderSnapshotSubscriber } from './subscribers/order-pre-order-snapshot.subscriber';

/**
 * Tags each placed order with a small, read-only snapshot of its pre-order
 * state, so the dashboard can tell pre-orders apart from regular orders even
 * after the product's pre-order settings are changed.
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  providers: [OrderPreOrderSnapshotSubscriber],
  configuration: config => {
    config.customFields = {
      ...config.customFields,
      Order: [
        ...(config.customFields?.Order ?? []),
        {
          name: 'preOrder',
          type: 'boolean',
          nullable: true,
          readonly: true,
          label: [
            { languageCode: LanguageCode.en, value: 'Pre-order order' },
          ],
          description: [
            {
              languageCode: LanguageCode.en,
              value:
                'Set automatically when the order is placed: whether it contains pre-order products.',
            },
          ],
          ui: { tab: 'Pre-order' },
        },
        {
          name: 'preOrderReleaseDate',
          type: 'datetime',
          nullable: true,
          readonly: true,
          label: [
            { languageCode: LanguageCode.en, value: 'Pre-order release date' },
          ],
          description: [
            {
              languageCode: LanguageCode.en,
              value:
                'The earliest release date among the pre-order products in this order.',
            },
          ],
          ui: { tab: 'Pre-order' },
        },
      ],
    };
    return config;
  },
  compatibility: '^3.7.1',
  dashboard: './dashboard/index.tsx',
})
export class PreOrderPlugin {}
