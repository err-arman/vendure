import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { EventBus, Logger, OrderPlacedEvent } from '@vendure/core';
import { DeliveryAreaService } from '../services/delivery-area.service';

@Injectable()
export class OrderDeliverySnapshotSubscriber implements OnApplicationBootstrap {
  constructor(
    private eventBus: EventBus,
    private deliveryAreaService: DeliveryAreaService,
  ) {}

  onApplicationBootstrap() {
    this.eventBus.ofType(OrderPlacedEvent).subscribe(async event => {
      try {
        await this.deliveryAreaService.freezeSnapshot(event.ctx, event.order);
      } catch (error) {
        Logger.error(
          `Failed to freeze delivery snapshot for order ${event.order.id}`,
          undefined,
          error instanceof Error ? error.stack : String(error),
        );
      }
    });
  }
}
