import { defineDashboardExtension } from '@vendure/dashboard';
import { OrderPreOrderBlock } from './order-pre-order-block';
import { OrderPreOrderCell } from './order-pre-order-cell';

defineDashboardExtension({
  dataTables: [
    {
      pageId: 'order-list',
      displayComponents: [
        {
          column: 'preOrder',
          component: OrderPreOrderCell,
        },
      ],
      viewOptionDefaults: {
        columnVisibility: { preOrder: true },
        columnOrder: ['preOrder'],
      },
    },
  ],
  pageBlocks: [
    {
      id: 'order-pre-order',
      title: 'Order type',
      location: {
        pageId: 'order-detail',
        // Replaces the native read-only custom-fields card: the two order
        // custom fields are the only ones this plugin defines, and rendering
        // them as a disabled form added a "Save" button that can never do
        // anything. If more Order custom fields are added later, this block
        // has to render them too (or the replacement should be removed).
        position: { blockId: 'custom-fields', order: 'replace' },
        column: 'main',
      },
      component: OrderPreOrderBlock,
      requiresPermission: ['ReadOrder'],
    },
  ],
});
