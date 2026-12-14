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
});
