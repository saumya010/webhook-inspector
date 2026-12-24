import type { DeliveryOrdering, OrderingConfig, OrderingField } from "../types/models.js";
import { readPath, toIdentifierOrHash } from "../lib/fields.js";

// Stripe's own `created` is second-resolution and Stripe says not to order by
// it, so its preset has no occurred-at: received_at is used and marked.
export const ORDERING_PRESETS: Record<"stripe" | "shopify", { key: OrderingField; occurred_at?: OrderingField }> = {
  stripe: { key: { from: "body", name_or_path: "data.object.id" } },
  shopify: {
    key: { from: "body", name_or_path: "id" },
    occurred_at: { from: "header", name_or_path: "x-shopify-triggered-at" },
  },
};

export function resolveOrdering(config: OrderingConfig) {
  return "preset" in config ? ORDERING_PRESETS[config.preset] : config;
}

/**
 * Ordering metadata for one delivery (ADR 0002): the service never reorders;
 * it forwards an Ordering Key and Occurred-At so the receiver can apply
 * newest-wins. Undefined when the endpoint has no ordering config or the
 * event carries no key.
 */
export function extractOrdering(
  config: OrderingConfig | undefined,
  headers: Record<string, string>,
  parsedBody: unknown,
  receivedAt: Date,
): DeliveryOrdering | undefined {
  if (!config) return undefined;
  const { key: keyField, occurred_at: occurredField } = resolveOrdering(config);
  const key = toIdentifierOrHash(readField(keyField, headers, parsedBody));
  if (!key) return undefined;

  const occurredAt = occurredField ? parseTime(readField(occurredField, headers, parsedBody)) : undefined;
  return occurredAt
    ? { key, occurred_at: occurredAt, occurred_at_source: "provider" }
    : { key, occurred_at: receivedAt, occurred_at_source: "received" };
}

function readField(field: OrderingField, headers: Record<string, string>, parsedBody: unknown): unknown {
  return field.from === "header"
    ? headers[field.name_or_path.toLowerCase()]
    : readPath(parsedBody, field.name_or_path);
}

// Accepts unix seconds, unix milliseconds, or a date string; anything else
// (including an unparseable string) is undefined, so the caller falls back
// to received_at.
function parseTime(raw: unknown): Date | undefined {
  const isNumeric = typeof raw === "number" || (typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw));
  let ms: number;
  if (isNumeric) {
    const n = Number(raw);
    ms = n < 1e12 ? n * 1000 : n; // below 1e12 it can only be seconds
  } else if (typeof raw === "string") {
    ms = Date.parse(raw);
  } else {
    return undefined;
  }
  return Number.isFinite(ms) ? new Date(ms) : undefined;
}
