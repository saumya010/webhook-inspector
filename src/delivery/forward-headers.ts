import { createHmac } from "node:crypto";
import type { DeliveryOrdering } from "../types/models.js";

export interface ForwardHeadersInput {
  // Stable across every retry, stale-claim recovery and replay, so the
  // receiving app can dedupe on it (Standard Webhooks `webhook-id`).
  deliveryId: string;
  originalHeaders: Record<string, string>;
  body: string;
  // Destination signing secret; Standard Webhooks `whsec_<base64>` form, or
  // any other string used as raw bytes. Absent = forward unsigned.
  secret?: string;
  now: Date;
  ordering?: DeliveryOrdering;
  // A newer delivery for the same Ordering Key was already delivered.
  superseded?: boolean;
}

// Never forwarded: hop-by-hop and length (fetch sets its own), credentials
// meant for this service, and provider signatures — their timestamps go stale
// on our retries, and our own webhook-signature replaces them. Upstream
// Standard Webhooks headers are dropped because ours take their place.
const NEVER_FORWARDED_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
  "transfer-encoding", "upgrade", "host", "content-length",
  "authorization", "cookie",
  "stripe-signature", "x-hub-signature", "x-hub-signature-256", "x-shopify-hmac-sha256",
  "x-webhook-signature",
  "webhook-id", "webhook-timestamp", "webhook-signature",
]);

export function buildForwardHeaders(input: ForwardHeadersInput): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  for (const [name, value] of Object.entries(input.originalHeaders)) {
    const lower = name.toLowerCase();
    // x-inspector-* are ours alone; a sender must not be able to spoof them.
    if (!NEVER_FORWARDED_HEADERS.has(lower) && !lower.startsWith("x-inspector-")) headers[lower] = value;
  }

  const timestamp = String(Math.floor(input.now.getTime() / 1000));
  headers["webhook-id"] = input.deliveryId;
  headers["webhook-timestamp"] = timestamp;
  if (input.ordering) {
    headers["x-inspector-ordering-key"] = input.ordering.key;
    headers["x-inspector-occurred-at"] = input.ordering.occurred_at.toISOString();
    headers["x-inspector-occurred-at-source"] = input.ordering.occurred_at_source;
  }
  if (input.superseded) headers["x-inspector-superseded"] = "true";
  if (input.secret) {
    headers["webhook-signature"] = sign(input.secret, input.deliveryId, timestamp, input.body);
  }
  return headers;
}

// Standard Webhooks: base64(HMAC-SHA256(key, "<id>.<timestamp>.<body>")),
// sent as "v1,<sig>".
function sign(secret: string, id: string, timestamp: string, body: string): string {
  const key = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf8");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return `v1,${signature}`;
}
