import {
  bootstrap,
  RequestContext,
  RequestContextService,
  ChannelService,
} from '@vendure/core';
import { config } from '../../../vendure-config';
import { DeliveryAreaService } from '../services/delivery-area.service';

export async function ensureDeliveryShippingMethods() {
  return bootstrap(config).then(async app => {
    const deliveryAreaService = app.get(DeliveryAreaService);
    const channelService = app.get(ChannelService);
    const requestContextService = app.get(RequestContextService);
    const channels = await channelService.findAll(
      await requestContextService.create({ apiType: 'admin', channelOrToken: await channelService.getDefaultChannel() }),
    );
    for (const channel of channels.items) {
      const ctx = await requestContextService.create({
        apiType: 'admin',
        channelOrToken: channel,
      });
      await deliveryAreaService.ensureDeliveryShippingMethod(ctx);
    }
  });
}

if (require.main === module) {
  ensureDeliveryShippingMethods()
    .then(() => process.exit(0))
    .catch(error => {
      console.error(error);
      process.exit(1);
    });
}
