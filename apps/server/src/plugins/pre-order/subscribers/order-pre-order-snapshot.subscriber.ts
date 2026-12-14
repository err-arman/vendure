import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import {
  EventBus,
  Logger,
  Order,
  OrderLine,
  OrderPlacedEvent,
  OrderService,
  RequestContext,
  TransactionalConnection,
} from '@vendure/core';

interface PreOrderProductFields {
  isPreOrder?: boolean | null;
  releaseDate?: Date | string | null;
  preOrderStartDate?: Date | string | null;
  preOrderEndDate?: Date | string | null;
}

function timestamp(value: Date | string | null | undefined): number | null {
  if (!value) {
    return null;
  }
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * Matches the storefront's `resolvePreOrder`: only a product that is in the
 * open pre-order window at the moment the order is placed counts as a
 * pre-order. Released, coming-soon and ended products are normal purchases.
 */
function isOpenPreOrder(fields: PreOrderProductFields | undefined, nowMs: number) {
  if (fields?.isPreOrder !== true) {
    return false;
  }
  const release = timestamp(fields.releaseDate);
  if (release !== null && nowMs >= release) {
    return false;
  }
  const start = timestamp(fields.preOrderStartDate);
  if (start !== null && nowMs < start) {
    return false;
  }
  const end = timestamp(fields.preOrderEndDate);
  if (end !== null && nowMs > end) {
    return false;
  }
  return true;
}

@Injectable()
export class OrderPreOrderSnapshotSubscriber implements OnApplicationBootstrap {
  constructor(
    private eventBus: EventBus,
    private connection: TransactionalConnection,
    private orderService: OrderService,
  ) {}

  onApplicationBootstrap() {
    this.eventBus.ofType(OrderPlacedEvent).subscribe(async event => {
      try {
        await this.snapshotOrder(event.ctx, event.order);
      } catch (error) {
        Logger.error(
          `Failed to store the pre-order snapshot for order ${event.order.id}`,
          undefined,
          error instanceof Error ? error.stack : String(error),
        );
      }
    });
  }

  private async snapshotOrder(ctx: RequestContext, order: Order) {
    const lines = await this.connection.getRepository(ctx, OrderLine).find({
      where: { order: { id: order.id } },
      relations: { productVariant: { product: true } },
    });

    const nowMs = (order.orderPlacedAt ?? new Date()).getTime();
    const preOrderLines = lines.filter(line => {
      const customFields = line.productVariant?.product
        ?.customFields as PreOrderProductFields | undefined;
      return isOpenPreOrder(customFields, nowMs);
    });

    const releaseTimestamps = preOrderLines
      .map(line => {
        const customFields = line.productVariant?.product
          ?.customFields as PreOrderProductFields | undefined;
        return timestamp(customFields?.releaseDate);
      })
      .filter((value): value is number => value !== null);

    await this.orderService.updateCustomFields(ctx, order.id, {
      preOrder: preOrderLines.length > 0,
      preOrderReleaseDate: releaseTimestamps.length
        ? new Date(Math.min(...releaseTimestamps))
        : null,
    });
  }
}
