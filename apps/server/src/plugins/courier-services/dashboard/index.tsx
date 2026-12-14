import { defineDashboardExtension } from '@vendure/dashboard';
import { CourierOrderBlock } from './courier-order-block';
import { CourierServicesPage } from './courier-services-page';

defineDashboardExtension({
  routes: [
    {
      path: '/courier-services',
      component: () => <CourierServicesPage />,
      navMenuItem: {
        sectionId: 'settings',
        title: 'Courier Services',
        url: '/courier-services',
        order: 660,
        requiresPermission: ['ReadCourierSettings'],
      },
    },
  ],
  detailForms: [
    {
      pageId: 'order-detail',
      extendDetailDocument: `
        query {
          order {
            currencyCode
            shippingAddress {
              fullName
              streetLine1
              streetLine2
              city
              province
              postalCode
              phoneNumber
            }
            lines {
              id
              quantity
            }
            fulfillments {
              method
              state
              trackingCode
              lines {
                orderLineId
                quantity
              }
            }
          }
        }
      `,
    },
  ],
  pageBlocks: [
    {
      id: 'order-courier-booking',
      title: 'Courier booking',
      location: {
        pageId: 'order-detail',
        position: { blockId: 'customer', order: 'after' },
        column: 'side',
      },
      component: CourierOrderBlock,
      requiresPermission: ['UpdateOrder'],
    },
  ],
});
