import type { EndpointDoc, EventIdSource } from "../types/models.js";
import { DEFAULT_EVENT_ID_SOURCE } from "../verification/idempotency.js";

export interface ConfigError {
  error: string;
  field: string;
}

const MAX_NAME_LENGTH = 256;

/**
 * Validates the optional per-endpoint config fields at the trust boundary
 * (POST/PATCH /api/endpoints). Returns the first problem found, or null.
 * Fields that are absent are fine: absent means "today's behaviour".
 */
export function validateEndpointConfig(body: Record<string, unknown>): ConfigError | null {
  if (body.event_id_source !== undefined && !isEventIdSource(body.event_id_source)) {
    return { error: "invalid_event_id_source", field: "event_id_source" };
  }
  if (Array.isArray(body.destinations)) {
    for (const d of body.destinations as Array<Record<string, unknown>>) {
      if (d?.signing_secret_ref !== undefined && !isName(d.signing_secret_ref)) {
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
      return isName(v.name);
    case "body":
      // A leading $ would let a path be read as a Mongo operator if it is
      // ever used in a query; reject it outright.
      return isName(v.path) && !(v.path as string).startsWith("$");
    default:
      return false;
  }
}

function isName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH;
}

/** What actually applies to an endpoint, including defaults it doesn't store. */
export function effectiveConfig(
  endpoint: Pick<EndpointDoc, "event_id_source"> & { verification: Pick<EndpointDoc["verification"], "scheme"> },
) {
  return {
    event_id_source: endpoint.event_id_source ?? DEFAULT_EVENT_ID_SOURCE[endpoint.verification.scheme],
    event_id_source_is_default: endpoint.event_id_source === undefined,
  };
}
