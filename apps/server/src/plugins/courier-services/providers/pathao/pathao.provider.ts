import { Injectable } from "@nestjs/common";
import { RequestContext, UserInputError } from "@vendure/core";
import {
  CourierBookingInput,
  CourierBookingResult,
  CourierCredentials,
  CourierLocation,
  CourierMetadata,
  CourierProvider,
  CourierProviderInfo,
  CourierShipmentStatus,
} from "../courier-provider";

const DEFAULT_API_URL = "https://api-hermes.pathao.com";
const ACCESS_TOKEN_PATH = "/aladdin/api/v1/issue-token";
const TOKEN_CACHE_MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;

interface CachedToken {
  value: string;
  expiresAt: number;
}

/**
 * Pathao implementation of the shared `CourierProvider` contract.
 *
 * This is the only file that knows Pathao's auth, location endpoints, booking
 * payload and shipment-status endpoint. Other providers should mirror this class without
 * changing the service, schema or dashboard.
 */
@Injectable()
export class PathaoProvider implements CourierProvider {
  readonly info: CourierProviderInfo = {
    code: "pathao",
    name: "Pathao",
    description: "Book Pathao parcels from the order detail page.",
    credentialFields: [
      {
        name: "clientId",
        label: "Client ID",
        type: "text",
        required: true,
      },
      {
        name: "clientSecret",
        label: "Client secret",
        type: "password",
        required: true,
      },
      {
        name: "username",
        label: "Merchant username",
        type: "text",
        required: true,
      },
      {
        name: "password",
        label: "Merchant password",
        type: "password",
        required: true,
      },
      {
        name: "storeId",
        label: "Pathao store ID",
        type: "number",
        required: true,
        placeholder: "e.g. 590",
        help: "Numeric store ID from the Pathao merchant panel.",
      },
    ],
    locationLevels: [
      { key: "cityId", label: "Pathao city", required: true },
      { key: "zoneId", label: "Pathao zone", parent: "cityId", required: true },
      {
        key: "areaId",
        label: "Pathao area (optional)",
        parent: "zoneId",
        required: false,
      },
    ],
  };

  private readonly tokens = new Map<string, CachedToken>();

  normalizeCredentials(input: Record<string, unknown>): CourierCredentials {
    const read = (name: string) =>
      typeof input[name] === "string" ? input[name].trim() : "";
    const credentials: CourierCredentials = {
      clientId: read("clientId"),
      clientSecret: read("clientSecret"),
      username: read("username"),
      password: typeof input.password === "string" ? input.password : "",
      storeId: read("storeId"),
    };
    if (
      !credentials.clientId ||
      !credentials.clientSecret ||
      !credentials.username ||
      !credentials.password ||
      !/^\d+$/.test(credentials.storeId) ||
      !Number.isSafeInteger(Number(credentials.storeId)) ||
      Number(credentials.storeId) <= 0
    ) {
      throw new UserInputError(
        "Enter all Pathao credentials and a numeric store ID",
      );
    }
    return credentials;
  }

  getMetadata(credentials: CourierCredentials): CourierMetadata {
    return { storeId: credentials.storeId };
  }

  async getLocations(
    ctx: RequestContext,
    credentials: CourierCredentials,
    level: string,
    parentId?: string,
  ): Promise<CourierLocation[]> {
    const accessToken = await this.getAccessToken(ctx, credentials);
    switch (level) {
      case "cityId":
        return this.fetchLocations(accessToken, "/aladdin/api/v1/city-list");
      case "zoneId":
        return this.fetchLocations(
          accessToken,
          `/aladdin/api/v1/cities/${requireNumericId(parentId)}/zone-list`,
        );
      case "areaId":
        return this.fetchLocations(
          accessToken,
          `/aladdin/api/v1/zones/${requireNumericId(parentId)}/area-list`,
        );
      default:
        throw new UserInputError(`Unknown Pathao location level "${level}"`);
    }
  }

  validateBooking(
    _ctx: RequestContext,
    _credentials: CourierCredentials,
    input: CourierBookingInput,
  ): void {
    if (input.order.currencyCode !== "BDT") {
      throw new UserInputError(
        "Pathao booking currently supports BDT orders only",
      );
    }
    if (
      !input.recipientName ||
      !input.recipientPhone ||
      !input.recipientAddress
    ) {
      throw new UserInputError(
        "Enter a recipient name, phone, and shipping address",
      );
    }
    const cityId = toPositiveInteger(input.location.cityId);
    const zoneId = toPositiveInteger(input.location.zoneId);
    const areaId = toOptionalPositiveInteger(input.location.areaId);
    if (!cityId || !zoneId || areaId === null) {
      throw new UserInputError("Select valid Pathao city and zone values");
    }
    if (!Number.isInteger(input.amountToCollect) || input.amountToCollect < 0) {
      throw new UserInputError(
        "The COD amount must be a non-negative whole number of BDT",
      );
    }
    if (
      !Number.isFinite(input.itemWeightKg) ||
      input.itemWeightKg < 0.5 ||
      input.itemWeightKg > 10
    ) {
      throw new UserInputError(
        "The parcel weight must be between 0.5 and 10 kg",
      );
    }
  }

  async bookShipment(
    ctx: RequestContext,
    credentials: CourierCredentials,
    input: CourierBookingInput,
  ): Promise<CourierBookingResult> {
    const cityId = toPositiveInteger(input.location.cityId);
    const zoneId = toPositiveInteger(input.location.zoneId);
    const areaId =
      toOptionalPositiveInteger(input.location.areaId) ?? undefined;
    const payload = {
      store_id: Number(credentials.storeId),
      merchant_order_id: input.order.code,
      recipient_name: input.recipientName,
      recipient_phone: input.recipientPhone,
      recipient_address: input.recipientAddress,
      recipient_city: cityId,
      recipient_zone: zoneId,
      recipient_area: areaId,
      delivery_type: 48,
      item_type: 2,
      item_quantity: input.lines.reduce(
        (quantity, line) => quantity + line.quantity,
        0,
      ),
      item_weight: input.itemWeightKg,
      amount_to_collect: input.amountToCollect,
      item_description: `Order ${input.order.code}`,
    };
    const accessToken = await this.getAccessToken(ctx, credentials);
    const response = await this.requestWithToken(
      accessToken,
      "/aladdin/api/v1/orders",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
    const data = isRecord(response.data) ? response.data : response;
    const consignmentId =
      getNonEmptyString(data.consignment_id) ??
      getNonEmptyString(data.tracking_code);
    if (!consignmentId) {
      throw new Error(
        "Pathao returned no consignment ID. Check the Pathao merchant panel before retrying this order.",
      );
    }
    return { trackingCode: consignmentId };
  }

  async getShipmentStatus(
    ctx: RequestContext,
    credentials: CourierCredentials,
    trackingCode: string,
  ): Promise<CourierShipmentStatus> {
    const consignmentId = trackingCode.trim();
    if (!consignmentId) {
      throw new UserInputError("Pathao consignment ID is required");
    }
    const accessToken = await this.getAccessToken(ctx, credentials);
    const response = await this.requestWithToken(
      accessToken,
      `/aladdin/api/v1/orders/${encodeURIComponent(consignmentId)}/info`,
      { method: "GET" },
    );
    const data = isRecord(response.data) ? response.data : response;
    const status =
      getNonEmptyString(data.order_status) ??
      getNonEmptyString(data.order_status_slug);
    if (!status) {
      throw new Error(
        "Pathao status response did not contain a delivery status",
      );
    }
    return {
      status,
      updatedAt: getNonEmptyString(data.updated_at) ?? null,
    };
  }

  clearTokenCache(ctx: RequestContext): void {
    this.tokens.delete(String(ctx.channelId));
  }

  private async fetchLocations(
    accessToken: string,
    path: string,
  ): Promise<CourierLocation[]> {
    const response = await this.requestWithToken(accessToken, path, {
      method: "GET",
    });
    const rootData = response.data;
    const nestedData = isRecord(rootData) ? rootData.data : undefined;
    const entries = Array.isArray(rootData)
      ? rootData
      : Array.isArray(nestedData)
        ? nestedData
        : undefined;
    if (!entries) {
      throw new Error("Pathao returned an invalid location list");
    }
    return entries.map((entry, index) => {
      if (!isRecord(entry)) {
        throw new Error("Pathao returned an invalid location entry");
      }
      const id =
        getNonEmptyString(entry.city_id) ??
        getNonEmptyString(entry.zone_id) ??
        getNonEmptyString(entry.area_id) ??
        getNonEmptyString(entry.id);
      const name =
        getNonEmptyString(entry.city_name) ??
        getNonEmptyString(entry.zone_name) ??
        getNonEmptyString(entry.area_name) ??
        getNonEmptyString(entry.name);
      if (!id || !name) {
        throw new Error(
          `Pathao returned an incomplete location entry at index ${index}`,
        );
      }
      return { id, name };
    });
  }

  private async requestWithToken(
    accessToken: string,
    path: string,
    options: { method: "GET" | "POST"; body?: string },
  ): Promise<Record<string, unknown>> {
    const response = await fetch(`${getApiUrl()}${path}`, {
      method: options.method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body,
      signal: AbortSignal.timeout(30000),
    });
    const payload = await readJson(response, "Pathao request");
    if (!response.ok) {
      throw new Error(`Pathao request failed with HTTP ${response.status}`);
    }
    return payload;
  }

  private async getAccessToken(
    ctx: RequestContext,
    credentials: CourierCredentials,
  ): Promise<string> {
    const channelKey = String(ctx.channelId);
    const cached = this.tokens.get(channelKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const response = await fetch(`${getApiUrl()}${ACCESS_TOKEN_PATH}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        grant_type: "password",
        username: credentials.username,
        password: credentials.password,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const payload = await readJson(response, "Pathao authentication");
    if (!response.ok) {
      throw new Error(
        `Pathao authentication failed with HTTP ${response.status}`,
      );
    }
    const data = isRecord(payload.data) ? payload.data : payload;
    const accessToken = getNonEmptyString(data.access_token);
    if (!accessToken) {
      throw new Error(
        "Pathao authentication response did not contain an access token",
      );
    }
    const expiresIn =
      typeof data.expires_in === "number" ? data.expires_in : 3600;
    this.tokens.set(channelKey, {
      value: accessToken,
      expiresAt:
        Date.now() + Math.min(expiresIn * 1000, TOKEN_CACHE_MAX_AGE_MS),
    });
    return accessToken;
  }
}

function getApiUrl(): string {
  return (process.env.PATHAO_API_URL?.trim() || DEFAULT_API_URL).replace(
    /\/+$/,
    "",
  );
}

function requireNumericId(id: string | undefined): number {
  const parsed = Number(id);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new UserInputError("Pathao location ID must be a positive integer");
  }
  return parsed;
}

function toPositiveInteger(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Returns `undefined` when no area is selected, `null` when the value is
 * present but invalid.
 */
function toOptionalPositiveInteger(
  value: string | undefined,
): number | undefined | null {
  if (!value) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

async function readJson(
  response: Response,
  operation: string,
): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${operation} returned invalid JSON`);
  }
  if (!isRecord(payload)) {
    throw new Error(`${operation} returned an invalid response`);
  }
  return payload;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getNonEmptyString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}
