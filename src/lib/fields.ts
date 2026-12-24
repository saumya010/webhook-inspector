import { createHash } from "node:crypto";

// Shared by event-ID and ordering-key extraction: both read a value from a
// webhook's headers or parsed body and turn it into a stable identifier.

const MAX_ID_LENGTH = 256;

/** Reads a dot path from parsed JSON; undefined if any step is missing or not an object. */
export function readPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Turns a raw extracted value into an identifier string, or undefined if it
 * can't be one. Numbers are stringified; non-scalars and empty strings count
 * as absent; values over 256 chars are hashed rather than rejected, so a
 * provider's odd id never turns into a lost webhook.
 */
export function toIdentifierOrHash(raw: unknown): string | undefined {
  const value = typeof raw === "number" && Number.isFinite(raw) ? String(raw) : raw;
  if (typeof value !== "string" || value.length === 0) return undefined;
  if (value.length <= MAX_ID_LENGTH) return value;
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A header name, body path or env-var name supplied through the API. A
 * leading `$` is rejected so a value can never be read as a Mongo operator.
 */
export function isSafeName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH && !value.startsWith("$");
}
