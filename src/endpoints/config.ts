import type { EndpointDoc, EventIdSource, OrderingConfig } from "../types/models.js";
import { ORDERING_PRESETS, resolveOrdering } from "../delivery/ordering.js";
import { DEFAULT_EVENT_ID_SOURCE } from "../verification/idempotency.js";
import { isSafeName } from "../lib/fields.js";

export interface ConfigError {
  error: string;
  field: string;
}

/**
 * Validates the optional per-endpoint config fields at the trust boundary
 * (POST/PATCH /api/endpoints). Returns the first problem found, or null.
 * Fields that are absent are fine: absent means "today's behaviour".
 */
export function validateEndpointConfig(body: Record<string, unknown>): ConfigError | null {
  // null is allowed for these: PATCH with null clears the field.
  if (body.event_id_source != null && !isEventIdSource(body.event_id_source)) {
    return { error: "invalid_event_id_source", field: "event_id_source" };
  }
  if (body.ordering != null && !isOrderingConfig(body.ordering)) {
    return { error: "invalid_ordering", field: "ordering" };
  }
  if (Array.isArray(body.destinations)) {
    for (const d of body.destinations as Array<Record<string, unknown>>) {
      if (d?.signing_secret_ref !== undefined && !isSafeName(d.signing_secret_ref)) {
        return { error: "invalid_signing_secret_ref", field: "destinations" };
      }
    }
  }
  return null;
}

function isEventIdSource(value: unknown): value is EventIdSource {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  switch (v.from) {
    case "none":
      return true;
    case "header":
      return isSafeName(v.name);
    case "body":
      return isSafeName(v.path);
    default:
      return false;
  }
}

function isOrderingConfig(value: unknown): value is OrderingConfig {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if ("preset" in v) return typeof v.preset === "string" && Object.hasOwn(ORDERING_PRESETS, v.preset);
  return isOrderingField(v.key) && (v.occurred_at === undefined || isOrderingField(v.occurred_at));
}

function isOrderingField(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (v.from === "header" || v.from === "body") && isSafeName(v.name_or_path);
}

/** What actually applies to an endpoint, including defaults it doesn't store. */
export function effectiveConfig(
  endpoint: Pick<EndpointDoc, "event_id_source" | "ordering"> & {
    verification: Pick<EndpointDoc["verification"], "scheme">;
  },
) {
  return {
    event_id_source: endpoint.event_id_source ?? DEFAULT_EVENT_ID_SOURCE[endpoint.verification.scheme],
    event_id_source_is_default: endpoint.event_id_source === undefined,
    ordering: endpoint.ordering ? resolveOrdering(endpoint.ordering) : null,
  };
}
