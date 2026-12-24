import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import type { EventIdSource, VerificationScheme } from "../types/models.js";

export interface IdempotencyKeyInput {
  scheme: VerificationScheme;
  slug: string;
  rawBody: string;
  headers: Record<string, string>;
  parsedBody: unknown;
  eventIdSource?: EventIdSource;
}

export type IdempotencySource = "event_id" | "body_hash" | "none";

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
  const eventId = normalizeEventId(raw);
  if (eventId) return { key: `${prefix}:${eventId}`, source: "event_id" };
  return { key: `${prefix}:body:${bodyHash(input)}`, source: "body_hash" };
}

const MAX_EVENT_ID_LENGTH = 256;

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

export function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

// Only strings and numbers can identify an event; anything else counts as
// absent and falls back to the body hash. Overlong ids are hashed, not
// rejected — a provider's odd id shouldn't turn into lost webhooks.
function normalizeEventId(raw: unknown): string | undefined {
  const value = typeof raw === "number" && Number.isFinite(raw) ? String(raw) : raw;
  if (typeof value !== "string" || value.length === 0) return undefined;
  if (value.length <= MAX_EVENT_ID_LENGTH) return value;
  return createHash("sha256").update(value).digest("hex");
}

// No signature timestamp in the hash: Stripe-style and Standard Webhooks
// senders re-sign every retry with a fresh one, which made retries look new.
function bodyHash(input: IdempotencyKeyInput): string {
  return createHash("sha256").update(input.slug).update(input.rawBody).digest("hex");
}
