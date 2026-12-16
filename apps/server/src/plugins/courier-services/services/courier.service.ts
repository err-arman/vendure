import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { OrderLineInput } from '@vendure/common/lib/generated-types';
import {
  CreateFulfillmentResult,
  Fulfillment,
  FulfillmentService,
  ID,
  Order,
  RequestContext,
  TransactionalConnection,
  UserInputError,
} from '@vendure/core';
import { decryptCourierCredentials, encryptCourierCredentials } from '../crypto';
import {
  CourierBookingAttempt,
  CourierBookingAttemptState,
} from '../entities/courier-booking-attempt.entity';
import { CourierCredentials } from '../entities/courier-credentials.entity';
import {
  CourierBookingInput,
  CourierProvider,
  CourierProviderInfo,
  CourierShipmentStatus,
  findCourierProvider,
  courierProviders,
} from '../providers';

export interface CourierMetadataEntry {
  key: string;
  value: string;
}

export interface CourierConnectionStatus {
  providerCode: string;
  configured: boolean;
  metadata: CourierMetadataEntry[];
}

export interface CourierBookingStatus {
  state: CourierBookingAttemptState | 'NONE';
  trackingCode: string | null;
  canClear: boolean;
}

export type CourierFulfillmentArgs = Record<string, unknown>;

@Injectable()
export class CourierService {
  constructor(
    private connection: TransactionalConnection,
    private fulfillmentService: FulfillmentService,
  ) {}

  listProviders(): CourierProviderInfo[] {
    return courierProviders.map(provider => provider.info);
  }

  async connections(
    ctx: RequestContext,
  ): Promise<CourierConnectionStatus[]> {
    const records = await this.connection
      .getRepository(ctx, CourierCredentials)
      .find({ where: { channelId: ctx.channelId } });
    return courierProviders.map(provider => {
      const record = records.find(
        candidate => candidate.providerCode === provider.info.code,
      );
      return {
        providerCode: provider.info.code,
        configured: Boolean(record),
        metadata: record ? toMetadataEntries(record.metadata) : [],
      };
    });
  }

  async connectionStatus(
    ctx: RequestContext,
    providerCode: string,
  ): Promise<CourierConnectionStatus> {
    const provider = this.requireProvider(providerCode);
    const record = await this.connection
      .getRepository(ctx, CourierCredentials)
      .findOne({ where: { channelId: ctx.channelId, providerCode } });
    return {
      providerCode: provider.info.code,
      configured: Boolean(record),
      metadata: record ? toMetadataEntries(record.metadata) : [],
    };
  }

  async saveCredentials(
    ctx: RequestContext,
    providerCode: string,
    rawValues: Record<string, unknown>,
  ): Promise<CourierConnectionStatus> {
    const provider = this.requireProvider(providerCode);
    const { storeName: rawStoreName, ...credentialValues } = rawValues;
    const storeName = readString(rawStoreName);
    if (!storeName) {
      throw new UserInputError('Store name is required');
    }
    const normalized = provider.normalizeCredentials(credentialValues);
    const encryptedCredentials = encryptCourierCredentials(
      JSON.stringify(normalized),
      encryptionKey(),
    );
    const repository = this.connection.getRepository(
      ctx,
      CourierCredentials,
    );
    const existing = await repository.findOne({
      where: { channelId: ctx.channelId, providerCode },
    });
    const record =
      existing ??
      repository.create({
        channelId: ctx.channelId,
        providerCode,
      });
    record.metadata = {
      ...provider.getMetadata(normalized),
      storeName,
    };
    record.encryptedCredentials = encryptedCredentials;
    await repository.save(record);
    provider.clearTokenCache?.(ctx);
    return this.connectionStatus(ctx, providerCode);
  }

  async removeCredentials(
    ctx: RequestContext,
    providerCode: string,
  ): Promise<CourierConnectionStatus> {
    const provider = this.requireProvider(providerCode);
    await this.connection
      .getRepository(ctx, CourierCredentials)
      .delete({ channelId: ctx.channelId, providerCode });
    provider.clearTokenCache?.(ctx);
    return {
      providerCode: provider.info.code,
      configured: false,
      metadata: [],
    };
  }

  async locations(
    ctx: RequestContext,
    providerCode: string,
    level: string,
    parentId?: string,
  ) {
    const provider = this.requireProvider(providerCode);
    const credentials = await this.getCredentials(ctx, providerCode);
    return provider.getLocations(ctx, credentials, level, parentId);
  }

  async bookingStatus(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
  ): Promise<CourierBookingStatus> {
    await this.assertProvider(providerCode);
    const attempt = await this.connection
      .getRepository(ctx, CourierBookingAttempt)
      .findOne({
        where: { channelId: ctx.channelId, providerCode, orderId },
      });
    return this.toBookingStatus(attempt);
  }

  async shipmentStatus(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
  ): Promise<CourierShipmentStatus> {
    const provider = this.requireProvider(providerCode);
    if (!provider.getShipmentStatus) {
      throw new UserInputError(
        `${provider.info.name} does not support live shipment status`,
      );
    }
    const attempt = await this.connection
      .getRepository(ctx, CourierBookingAttempt)
      .findOne({
        where: { channelId: ctx.channelId, providerCode, orderId },
      });
    if (!attempt?.trackingCode) {
      throw new UserInputError(
        `No booked ${provider.info.name} shipment was found for this order`,
      );
    }
    const credentials = await this.getCredentials(ctx, providerCode);
    return provider.getShipmentStatus(
      ctx,
      credentials,
      attempt.trackingCode,
    );
  }

  async clearBookingAttempt(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
  ): Promise<CourierBookingStatus> {
    await this.assertProvider(providerCode);
    const repository =
      this.connection.rawConnection.getRepository(CourierBookingAttempt);
    const attempt = await repository.findOne({
      where: { channelId: ctx.channelId, providerCode, orderId },
    });
    if (!attempt) {
      return this.toBookingStatus(null);
    }
    if (attempt.state === 'BOOKED') {
      throw new UserInputError(
        'A successful booking cannot be cleared. If the courier cancelled the shipment, release the booking instead.',
      );
    }
    if (attempt.state === 'CLEARED') {
      return this.toBookingStatus(attempt);
    }
    if (!this.canClearAttempt(attempt)) {
      throw new UserInputError(
        'Wait for the request to finish, or verify its status before clearing it',
      );
    }
    const result = await repository.update(
      { id: attempt.id, state: attempt.state },
      { state: 'CLEARED', trackingCode: null },
    );
    if (!result.affected) {
      throw new UserInputError(
        'The booking status changed; reload and check again',
      );
    }
    return this.bookingStatus(ctx, providerCode, orderId);
  }

  /**
   * Retires a completed booking so the order can be booked again.
   *
   * This is the recovery path for a shipment the courier cancelled outside
   * Vendure (for example a Pathao pickup cancelled after a wrong COD amount).
   * The courier merchant panel is the source of truth for that cancellation;
   * the caller confirms it before calling this. The active Vendure fulfillment
   * is cancelled through the fulfillment state machine (so stock and order
   * state stay consistent) and the local attempt is cleared, which reopens the
   * booking form.
   *
   * Only `Pending` fulfillments are cancelled automatically. A shipment that
   * has already been marked `Shipped` or `Delivered` in Vendure must be handled
   * through the normal fulfillment controls first.
   */
  async releaseCourierBooking(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
  ): Promise<CourierBookingStatus> {
    const provider = this.requireProvider(providerCode);
    const repository =
      this.connection.rawConnection.getRepository(CourierBookingAttempt);
    const attempt = await repository.findOne({
      where: { channelId: ctx.channelId, providerCode, orderId },
    });
    if (!attempt) {
      throw new UserInputError(
        `No ${provider.info.name} booking exists for this order`,
      );
    }
    if (attempt.state === 'CLEARED') {
      return this.toBookingStatus(attempt);
    }
    if (attempt.state !== 'BOOKED') {
      throw new UserInputError(
        `Only a completed ${provider.info.name} booking can be released. Check the request status first.`,
      );
    }

    const fulfillments = await this.activeCourierFulfillments(
      ctx,
      providerCode,
      orderId,
    );
    const unshippable = fulfillments.find(
      fulfillment => fulfillment.state !== 'Pending',
    );
    if (unshippable) {
      throw new UserInputError(
        `The ${provider.info.name} fulfillment is already ${unshippable.state}. Cancel it from the order's fulfillment controls before releasing the booking.`,
      );
    }
    for (const fulfillment of fulfillments) {
      const transition = await this.fulfillmentService.transitionToState(
        ctx,
        fulfillment.id,
        'Cancelled',
      );
      if ('transitionError' in transition) {
        throw new UserInputError(
          `Could not cancel the Vendure fulfillment: ${transition.transitionError}`,
        );
      }
    }

    const result = await repository.update(
      { id: attempt.id, state: 'BOOKED' },
      { state: 'CLEARED', trackingCode: null },
    );
    if (!result.affected) {
      throw new UserInputError(
        'The booking status changed; reload and check again',
      );
    }
    return this.bookingStatus(ctx, providerCode, orderId);
  }

  async createFulfillment(
    ctx: RequestContext,
    providerCode: string,
    orders: Order[],
    lines: OrderLineInput[],
    args: CourierFulfillmentArgs,
  ): Promise<CreateFulfillmentResult> {
    const provider = this.requireProvider(providerCode);
    const providerName = provider.info.name;
    if (orders.length !== 1) {
      throw new Error(`${providerName} booking supports one order at a time`);
    }
    const [order] = orders;
    if (order.active || order.state === 'Cancelled') {
      throw new Error(
        `${providerName} booking is available only for placed, active orders`,
      );
    }
    this.validateFulfillmentLines(lines, providerName);
    const existingBooking = await this.connection
      .getRepository(ctx, Fulfillment)
      .createQueryBuilder('fulfillment')
      .innerJoin('fulfillment.orders', 'order')
      .where('order.id = :orderId', { orderId: order.id })
      .andWhere('fulfillment.handlerCode = :handlerCode', {
        handlerCode: providerCode,
      })
      .andWhere('fulfillment.state != :cancelled', { cancelled: 'Cancelled' })
      .getCount();
    if (existingBooking > 0) {
      throw new Error(
        `This order already has an active ${providerName} fulfillment`,
      );
    }

    const credentials = await this.getCredentials(ctx, providerCode);
    const bookingInput: CourierBookingInput = {
      order,
      lines,
      recipientName: readString(args.recipientName),
      recipientPhone: readString(args.recipientPhone),
      recipientAddress: readString(args.recipientAddress),
      amountToCollect: Number(args.amountToCollect),
      itemWeightKg: Number(args.itemWeightKg),
      location: Object.fromEntries(
        provider.info.locationLevels.map(level => [
          level.key,
          readString(args[level.key]),
        ]),
      ),
    };
    await provider.validateBooking(ctx, credentials, bookingInput);

    const attemptToken = await this.reserveBooking(
      ctx,
      providerCode,
      order.id,
    );
    try {
      const result = await provider.bookShipment(
        ctx,
        credentials,
        bookingInput,
      );
      await this.markBookingBooked(
        ctx,
        providerCode,
        order.id,
        attemptToken,
        result.trackingCode,
      );
      return {
        method: providerName,
        trackingCode: result.trackingCode,
      };
    } catch (error) {
      await this.markBookingUnknown(ctx, providerCode, order.id, attemptToken);
      throw error;
    }
  }

  private async activeCourierFulfillments(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
  ): Promise<Fulfillment[]> {
    return this.connection
      .getRepository(ctx, Fulfillment)
      .createQueryBuilder('fulfillment')
      .innerJoin('fulfillment.orders', 'order')
      .where('order.id = :orderId', { orderId })
      .andWhere('fulfillment.handlerCode = :handlerCode', {
        handlerCode: providerCode,
      })
      .andWhere('fulfillment.state != :cancelled', { cancelled: 'Cancelled' })
      .getMany();
  }

  private validateFulfillmentLines(
    lines: OrderLineInput[],
    providerName: string,
  ): void {
    if (
      lines.length === 0 ||
      lines.some(
        line => !Number.isInteger(line.quantity) || line.quantity <= 0,
      )
    ) {
      throw new Error(
        `${providerName} booking must include at least one valid order item`,
      );
    }
  }

  private async reserveBooking(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
  ): Promise<string> {
    // Keep this outside Vendure's transaction so provider timeouts cannot erase
    // duplicate protection.
    const repository =
      this.connection.rawConnection.getRepository(CourierBookingAttempt);
    const where = { channelId: ctx.channelId, providerCode, orderId };
    const existing = await repository.findOne({ where });
    const attemptToken = randomUUID();
    if (existing) {
      if (existing.state !== 'CLEARED') {
        throw new Error(
          'A booking attempt already exists for this order. Check its status before retrying.',
        );
      }
      const result = await repository.update(
        { id: existing.id, state: 'CLEARED' },
        { state: 'PENDING', trackingCode: null, attemptToken },
      );
      if (!result.affected) {
        throw new Error('Another booking attempt was started for this order');
      }
      return attemptToken;
    }
    try {
      await repository.insert({
        ...where,
        attemptToken,
        state: 'PENDING',
        trackingCode: null,
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw new Error('Another booking attempt was started for this order');
      }
      throw error;
    }
    return attemptToken;
  }

  private async markBookingBooked(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
    attemptToken: string,
    trackingCode: string,
  ): Promise<void> {
    const result = await this.connection.rawConnection
      .getRepository(CourierBookingAttempt)
      .update(
        {
          channelId: ctx.channelId,
          providerCode,
          orderId,
          state: 'PENDING',
          attemptToken,
        },
        { state: 'BOOKED', trackingCode },
      );
    if (!result.affected) {
      throw new Error(
        'The booking attempt could not be marked as successful',
      );
    }
  }

  private async markBookingUnknown(
    ctx: RequestContext,
    providerCode: string,
    orderId: ID,
    attemptToken: string,
  ): Promise<void> {
    const result = await this.connection.rawConnection
      .getRepository(CourierBookingAttempt)
      .update(
        {
          channelId: ctx.channelId,
          providerCode,
          orderId,
          state: 'PENDING',
          attemptToken,
        },
        { state: 'UNKNOWN' },
      );
    if (!result.affected) {
      throw new Error(
        'The booking outcome is unknown; inspect the courier merchant panel',
      );
    }
  }

  private toBookingStatus(
    attempt: CourierBookingAttempt | null,
  ): CourierBookingStatus {
    return {
      state: attempt?.state ?? 'NONE',
      trackingCode: attempt?.trackingCode ?? null,
      canClear: attempt ? this.canClearAttempt(attempt) : false,
    };
  }

  private canClearAttempt(attempt: CourierBookingAttempt): boolean {
    if (attempt.state === 'UNKNOWN') {
      return true;
    }
    return (
      attempt.state === 'PENDING' &&
      Date.now() - attempt.updatedAt.getTime() >= 60_000
    );
  }

  private async getCredentials(
    ctx: RequestContext,
    providerCode: string,
  ): Promise<Record<string, string>> {
    const provider = this.requireProvider(providerCode);
    const record = await this.connection
      .getRepository(ctx, CourierCredentials)
      .createQueryBuilder('credentials')
      .where('credentials.channelId = :channelId', {
        channelId: ctx.channelId,
      })
      .andWhere('credentials.providerCode = :providerCode', { providerCode })
      .addSelect('credentials.encryptedCredentials')
      .getOne();
    if (!record) {
      throw new Error(
        `${provider.info.name} is not configured for the current channel`,
      );
    }
    const decrypted = decryptCourierCredentials(
      record.encryptedCredentials,
      encryptionKey(),
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(decrypted);
    } catch {
      throw new Error('Stored courier credentials could not be decoded');
    }
    if (!isRecord(parsed)) {
      throw new Error('Stored courier credentials are incomplete');
    }
    const credentials: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== 'string') {
        throw new Error('Stored courier credentials are incomplete');
      }
      credentials[key] = value;
    }
    return credentials;
  }

  private requireProvider(providerCode: string): CourierProvider {
    const provider = findCourierProvider(providerCode);
    if (!provider) {
      throw new UserInputError(`Unknown courier provider "${providerCode}"`);
    }
    return provider;
  }

  private async assertProvider(providerCode: string): Promise<void> {
    this.requireProvider(providerCode);
  }
}

function toMetadataEntries(
  metadata: Record<string, string> | null | undefined,
): CourierMetadataEntry[] {
  if (!metadata) {
    return [];
  }
  return Object.entries(metadata)
    .filter(([, value]) => typeof value === 'string')
    .map(([key, value]) => ({ key, value }));
}

function readString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

function encryptionKey(): string {
  const key = process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY ?? '';
  if (!key) {
    throw new Error('COURIER_CREDENTIALS_ENCRYPTION_KEY is not set');
  }
  return key;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    isRecord(error) &&
    isRecord(error.driverError) &&
    error.driverError.code === '23505'
  );
}
