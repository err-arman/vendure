import { Injectable } from '@nestjs/common';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import {
  ChannelService,
  ConfigArgService,
  EntityNotFoundError,
  EventBus,
  ListQueryBuilder,
  RequestContext,
  ShippingMethod,
  ShippingMethodService,
  Order,
  TranslatableSaver,
  TransactionalConnection,
  TranslatorService,
  UserInputError,
  Logger,
  OrderService,
  isGraphQlErrorResult,
  OrderModificationError,
} from '@vendure/core';
import { IsNull } from 'typeorm';
import { DeliveryArea } from '../entities/delivery-area.entity';
import { DeliveryAreaPrice } from '../entities/delivery-area-price.entity';
import { DeliveryAreaTranslation } from '../entities/delivery-area-translation.entity';
import { OrderDelivery } from '../entities/order-delivery.entity';
import { DeliveryAreaEvent } from '../events/delivery-area.event';
import {
  DeliveryAreaConfigurationError,
  DeliveryAreaIneligibleError,
  DeliveryAreaNotFoundError,
} from '../api/shop/delivery-area-errors';
import {
  DELIVERY_CALCULATOR_CODE,
  DELIVERY_ELIGIBILITY_CHECKER_CODE,
  DELIVERY_METHOD_CODE,
} from '../constants';

interface DeliveryAreaTranslationInput {
  id?: ID;
  languageCode: LanguageCode;
  name: string;
  description?: string;
}

interface DeliveryAreaPriceInput {
  currencyCode: CurrencyCode;
  price: number;
}

interface CreateDeliveryAreaInput {
  enabled?: boolean;
  price: number;
  sortOrder?: number;
  translations: DeliveryAreaTranslationInput[];
  prices?: DeliveryAreaPriceInput[];
}

interface UpdateDeliveryAreaInput {
  id: ID;
  enabled?: boolean;
  price?: number;
  sortOrder?: number;
  translations?: DeliveryAreaTranslationInput[];
  prices?: DeliveryAreaPriceInput[] | null;
}

@Injectable()
export class DeliveryAreaService {
  constructor(
    private connection: TransactionalConnection,
    private channelService: ChannelService,
    private shippingMethodService: ShippingMethodService,
    private translatableSaver: TranslatableSaver,
    private translator: TranslatorService,
    private listQueryBuilder: ListQueryBuilder,
    private eventBus: EventBus,
    private orderService: OrderService,
  ) {}

  async findAll(
    ctx: RequestContext,
    options?: any,
    includeArchived = false,
  ): Promise<PaginatedList<any>> {
    const sort = options?.sort && Object.keys(options.sort).length
      ? options.sort
      : { sortOrder: 'ASC', name: 'ASC' };
    const [items, totalItems] = await this.listQueryBuilder
      .build(DeliveryArea, { ...options, sort }, {
        relations: ['translations', 'prices'],
        where: includeArchived ? {} : { deletedAt: IsNull() },
        channelId: ctx.channelId,
        ctx,
      })
      .getManyAndCount();
    return {
      items: items.map(item => this.translator.translate(item, ctx)),
      totalItems,
    };
  }

  async findOne(ctx: RequestContext, id: ID) {
    const area = await this.connection.findOneInChannel(
      ctx,
      DeliveryArea,
      id,
      ctx.channelId,
      { relations: ['translations', 'prices'] },
    );
    return area ? this.translator.translate(area, ctx) : undefined;
  }

  async findOneActiveInChannel(ctx: RequestContext, id: ID) {
    const area = await this.connection.findOneInChannel(
      ctx,
      DeliveryArea,
      id,
      ctx.channelId,
      {
        relations: ['translations', 'prices'],
        where: { deletedAt: IsNull(), enabled: true },
      },
    );
    return area ? this.translator.translate(area, ctx) : undefined;
  }

  async create(ctx: RequestContext, input: CreateDeliveryAreaInput) {
    this.validateInput(input);
    const area = await this.translatableSaver.create({
      ctx,
      input,
      entityType: DeliveryArea,
      translationType: DeliveryAreaTranslation,
    });
    await this.channelService.assignToCurrentChannel(area, ctx);
    const saved = await this.connection.getRepository(ctx, DeliveryArea).save(area);
    await this.savePrices(ctx, saved, input.prices);
    await this.ensureDeliveryShippingMethod(ctx);
    const result = await this.findOne(ctx, saved.id);
    if (!result) {
      throw new EntityNotFoundError('DeliveryArea', saved.id);
    }
    await this.eventBus.publish(new DeliveryAreaEvent(ctx, result as DeliveryArea, 'created'));
    return result;
  }

  async update(ctx: RequestContext, input: UpdateDeliveryAreaInput) {
    const current = await this.findOne(ctx, input.id);
    if (!current) {
      throw new EntityNotFoundError('DeliveryArea', input.id);
    }
    this.validateInput(input);
    const updated = await this.translatableSaver.update({
      ctx,
      input,
      entityType: DeliveryArea,
      translationType: DeliveryAreaTranslation,
    });
    if (input.prices !== undefined) {
      await this.savePrices(ctx, updated, input.prices);
    }
    const saved = await this.connection.getRepository(ctx, DeliveryArea).save(updated);
    const result = await this.findOne(ctx, saved.id);
    if (!result) {
      throw new EntityNotFoundError('DeliveryArea', saved.id);
    }
    await this.eventBus.publish(new DeliveryAreaEvent(ctx, result as DeliveryArea, 'updated'));
    return result;
  }

  async softDelete(ctx: RequestContext, id: ID) {
    const area = await this.findOne(ctx, id);
    if (!area) {
      throw new EntityNotFoundError('DeliveryArea', id);
    }
    if (area.deletedAt) {
      return { result: 'DELETED', message: 'Delivery area was already archived' } as any;
    }
    const entity = await this.connection.findOneInChannel(ctx, DeliveryArea, id, ctx.channelId);
    if (!entity) {
      throw new EntityNotFoundError('DeliveryArea', id);
    }
    entity.deletedAt = new Date();
    await this.connection.getRepository(ctx, DeliveryArea).save(entity);
    await this.eventBus.publish(new DeliveryAreaEvent(ctx, entity, 'deleted'));
    return { result: 'DELETED', message: null } as any;
  }

  async findActiveQuotes(ctx: RequestContext) {
    const areas = await this.connection.getRepository(ctx, DeliveryArea).find({
      where: {
        enabled: true,
        deletedAt: IsNull(),
        channels: { id: ctx.channelId },
      },
      relations: ['translations', 'prices'],
      order: { sortOrder: 'ASC', id: 'ASC' },
    });
    return areas.map(area => {
      const translated = this.translator.translate(area, ctx);
      const price = this.resolvePrice(translated, ctx.currencyCode);
      return {
        id: translated.id,
        name: translated.name,
        description: translated.description,
        price,
        priceWithTax: price,
      };
    });
  }

  async ensureDeliveryShippingMethod(ctx: RequestContext) {
    const existing = await this.connection.getRepository(ctx, ShippingMethod).findOne({
      where: {
        code: DELIVERY_METHOD_CODE,
        deletedAt: IsNull(),
        channels: { id: ctx.channelId },
      },
    });
    if (existing) {
      return existing;
    }
    return this.shippingMethodService.create(ctx, {
      code: DELIVERY_METHOD_CODE,
      fulfillmentHandler: 'manual-fulfillment',
      checker: { code: DELIVERY_ELIGIBILITY_CHECKER_CODE, arguments: [] },
      calculator: { code: DELIVERY_CALCULATOR_CODE, arguments: [] },
      translations: [{
        languageCode: ctx.channel.defaultLanguageCode,
        name: 'Delivery',
        description: 'Delivery to your selected area',
      }],
    });
  }

  async removeDeliveryShippingMethod(ctx: RequestContext) {
    const methods = await this.shippingMethodService.findAll(ctx);
    const matches = methods.items.filter(method => method.code === DELIVERY_METHOD_CODE);
    for (const method of matches) {
      await this.shippingMethodService.softDelete(ctx, method.id);
    }
    return matches.length;
  }

  resolvePrice(area: DeliveryArea, currencyCode: CurrencyCode | string) {
    const match = area.prices?.find(price => price.currencyCode === currencyCode);
    return match?.price ?? area.price;
  }

  async setOrderDeliveryArea(
    ctx: RequestContext,
    order: Order,
    deliveryAreaId: ID,
  ) {
    if (order.state !== 'AddingItems' && order.state !== 'Draft') {
      return new OrderModificationError();
    }
    const area = await this.findOneActiveInChannel(ctx, deliveryAreaId);
    if (!area) {
      const exists = await this.findOne(ctx, deliveryAreaId);
      if (exists) {
        return new DeliveryAreaIneligibleError(
          'Delivery area is unavailable',
          'The delivery area is disabled or archived',
        );
      }
      return new DeliveryAreaNotFoundError();
    }
    const method = await this.connection.getRepository(ctx, ShippingMethod).findOne({
      where: {
        code: DELIVERY_METHOD_CODE,
        deletedAt: IsNull(),
        channels: { id: ctx.channelId },
      },
    });
    if (!method) {
      return new DeliveryAreaConfigurationError(
        'Delivery shipping method is not configured for this channel',
      );
    }
    await this.upsertSnapshot(ctx, order, area);
    const shippingResult = await this.orderService.setShippingMethod(
      ctx,
      order.id,
      [method.id],
    );
    if (isGraphQlErrorResult(shippingResult)) {
      return shippingResult;
    }
    return this.orderService.findOne(ctx, order.id, [
      'lines',
      'shippingLines',
      'shippingLines.shippingMethod',
    ]);
  }

  async getSnapshotForOrder(ctx: RequestContext, orderId: ID) {
    const snapshot = await this.getOrderDelivery(ctx, orderId);
    if (!snapshot) {
      return null;
    }
    return {
      deliveryAreaId: snapshot.deliveryAreaId,
      name: snapshot.name,
      price: snapshot.listPrice,
      priceWithTax: snapshot.priceWithTax,
      selectedAt: snapshot.selectedAt,
      frozenAt: snapshot.frozenAt,
    };
  }

  async getOrderDelivery(ctx: RequestContext, orderId: ID) {
    return this.connection.getRepository(ctx, OrderDelivery).findOne({
      where: { orderId },
    });
  }

  async upsertSnapshot(ctx: RequestContext, order: Order, area: DeliveryArea) {
    const repo = this.connection.getRepository(ctx, OrderDelivery);
    const existing = await this.getOrderDelivery(ctx, order.id);
    if (existing?.frozenAt) {
      return existing;
    }
    const price = this.resolvePrice(area, ctx.currencyCode);
    const snapshot = existing ?? repo.create({ orderId: order.id });
    snapshot.deliveryAreaId = area.id;
    snapshot.name = area.name;
    snapshot.listPrice = price;
    snapshot.listPriceIncludesTax = true;
    snapshot.taxRate = 0;
    snapshot.priceWithTax = price;
    snapshot.channelId = ctx.channelId;
    snapshot.selectedAt = existing?.selectedAt ?? new Date();
    snapshot.frozenAt = null;
    return repo.save(snapshot);
  }

  async freezeSnapshot(ctx: RequestContext, order: Order) {
    const repo = this.connection.getRepository(ctx, OrderDelivery);
    const snapshot = await this.getOrderDelivery(ctx, order.id);
    if (!snapshot) {
      return;
    }
    const line = order.shippingLines?.find(
      line => line.shippingMethod?.code === DELIVERY_METHOD_CODE,
    );
    if (line) {
      snapshot.listPrice = line.listPrice;
      snapshot.listPriceIncludesTax = line.listPriceIncludesTax;
      snapshot.taxRate = line.taxRate;
      snapshot.priceWithTax = line.priceWithTax;
    } else {
      Logger.warn(
        `Delivery snapshot for order ${order.id} had no delivery shipping line at placement`,
      );
    }
    snapshot.frozenAt = new Date();
    await repo.save(snapshot);
  }

  private async savePrices(
    ctx: RequestContext,
    area: DeliveryArea,
    prices?: DeliveryAreaPriceInput[] | null,
  ) {
    const repo = this.connection.getRepository(ctx, DeliveryAreaPrice);
    await repo.delete({ area: { id: area.id } as any });
    if (!prices?.length) {
      return;
    }
    const seen = new Set<string>();
    for (const price of prices) {
      if (!Number.isInteger(price.price) || price.price < 0) {
        throw new UserInputError('Delivery area prices must be non-negative integers');
      }
      if (seen.has(price.currencyCode)) {
        throw new UserInputError(`Duplicate delivery area price for ${price.currencyCode}`);
      }
      seen.add(price.currencyCode);
      await repo.save(repo.create({
        area,
        currencyCode: price.currencyCode,
        price: price.price,
      }));
    }
  }

  private validateInput(input: CreateDeliveryAreaInput | UpdateDeliveryAreaInput) {
    if ('price' in input && input.price !== undefined &&
      (!Number.isInteger(input.price) || input.price < 0)) {
      throw new UserInputError('Delivery area price must be a non-negative integer');
    }
    if ('sortOrder' in input && input.sortOrder !== undefined &&
      (!Number.isInteger(input.sortOrder) || input.sortOrder < 0 || input.sortOrder > 1_000_000)) {
      throw new UserInputError('Sort order must be an integer between 0 and 1000000');
    }
    if ('translations' in input && input.translations) {
      const codes = new Set<string>();
      for (const translation of input.translations) {
        if (!translation.name?.trim()) {
          throw new UserInputError('Each delivery area translation requires a name');
        }
        if (translation.name.trim().length > 120) {
          throw new UserInputError('Delivery area names are limited to 120 characters');
        }
        if (translation.description && translation.description.length > 5000) {
          throw new UserInputError('Delivery area descriptions are limited to 5000 characters');
        }
        if (codes.has(translation.languageCode)) {
          throw new UserInputError(`Duplicate translation for ${translation.languageCode}`);
        }
        codes.add(translation.languageCode);
      }
    }
  }
}
