import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { readPath, toIdentifierOrHash } from "../lib/fields.js";
import type { EventIdSource, IdempotencySource, VerificationScheme } from "../types/models.js";

export interface IdempotencyKeyInput {
  scheme: VerificationScheme;
  slug: string;
  rawBody: string;
  headers: Record<string, string>;
  parsedBody: unknown;
  eventIdSource?: EventIdSource;
}

export type { IdempotencySource };

export interface IdempotencyKey {
  key: string;
  source: IdempotencySource;
}

const KEY_PREFIX: Record<VerificationScheme, string> = {
  stripe: "stripe",
  github: "github",
  generic_hmac: "generic",
};

/**
 * Derives a stable idempotency key per provider. This is the only thing
 * that determines whether a redelivery is treated as new or a duplicate —
 * get this wrong and either duplicates slip through or distinct events
 * collide. See PRD §7.1: the enforcement itself is a unique index (scoped
 * per endpoint), not a check-then-act in application code.
 */
export function deriveIdempotencyKey(input: IdempotencyKeyInput): IdempotencyKey {
  const prefix = KEY_PREFIX[input.scheme];
  if (input.eventIdSource?.from === "none") {
    return { key: `${prefix}:none:${new ObjectId().toHexString()}`, source: "none" };
  }
  const raw = readEventId(input, input.eventIdSource ?? DEFAULT_EVENT_ID_SOURCE[input.scheme]);
  const eventId = toIdentifierOrHash(raw);
  if (eventId) return { key: `${prefix}:${eventId}`, source: "event_id" };
  return { key: `${prefix}:body:${bodyHash(input)}`, source: "body_hash" };
}

// Used when an endpoint sets no event_id_source; also shown to users as the
// effective setting (src/endpoints/config.ts), so the two can't drift apart.
export const DEFAULT_EVENT_ID_SOURCE: Record<VerificationScheme, Exclude<EventIdSource, { from: "none" }>> = {
  stripe: { from: "body", path: "id" },
  github: { from: "header", name: "x-github-delivery" },
  generic_hmac: { from: "header", name: "webhook-id" },
};

function readEventId(
  input: IdempotencyKeyInput,
  source: Exclude<EventIdSource, { from: "none" }>,
): unknown {
  return source.from === "header"
    ? input.headers[source.name.toLowerCase()] // ingest lowercases header names
    : readPath(input.parsedBody, source.path);
}

// No signature timestamp in the hash: Stripe-style and Standard Webhooks
// senders re-sign every retry with a fresh one, which made retries look new.
function bodyHash(input: IdempotencyKeyInput): string {
  return createHash("sha256").update(input.slug).update(input.rawBody).digest("hex");
}
