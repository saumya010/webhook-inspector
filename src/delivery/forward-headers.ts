import { createHmac } from "node:crypto";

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
}

// Never forwarded: hop-by-hop and length (fetch sets its own), credentials
// meant for this service, and provider signatures — their timestamps go stale
// on our retries, and our own webhook-signature replaces them. Upstream
// Standard Webhooks headers are dropped because ours take their place.
const DROPPED = new Set([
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
    if (!DROPPED.has(lower)) headers[lower] = value;
  }

  const timestamp = String(Math.floor(input.now.getTime() / 1000));
  headers["webhook-id"] = input.deliveryId;
  headers["webhook-timestamp"] = timestamp;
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
