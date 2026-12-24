import type { ActivitySchedule, EndpointDoc, EventIdSource, OrderingConfig } from "../types/models.js";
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
export function validateEndpointConfig(body: Record<string, unknown>, now: Date = new Date()): ConfigError | null {
  // null is allowed for these: PATCH with null clears the field.
  if (body.event_id_source != null && !isEventIdSource(body.event_id_source)) {
    return { error: "invalid_event_id_source", field: "event_id_source" };
  }
  if (body.ordering != null && !isOrderingConfig(body.ordering)) {
    return { error: "invalid_ordering", field: "ordering" };
  }
  if (body.activity_schedule != null && !isActivityScheduleInput(body.activity_schedule, now)) {
    return { error: "invalid_activity_schedule", field: "activity_schedule" };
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

const WEEKDAYS = new Set(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
// Below 5 minutes a 60s check can't tell a Gap from normal jitter.
const MIN_THRESHOLD_MIN = 5;

const isThreshold = (v: unknown) => Number.isInteger(v) && (v as number) >= MIN_THRESHOLD_MIN;

function isTimezone(v: unknown): boolean {
  if (typeof v !== "string" || v.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

function isActiveWindow(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const w = value as Record<string, unknown>;
  return (
    Array.isArray(w.days) &&
    w.days.length > 0 &&
    w.days.every((d) => typeof d === "string" && WEEKDAYS.has(d)) &&
    typeof w.start === "string" &&
    typeof w.end === "string" &&
    HHMM.test(w.start) &&
    HHMM.test(w.end) &&
    w.start !== w.end
  );
}

// `since` is server-set on every write (the clock never counts from before
// the schedule existed), so a client may not supply it.
function isActivityScheduleInput(value: unknown, now: Date): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if ("since" in v) return false;
  if (!isTimezone(v.timezone)) return false;
  if (!Array.isArray(v.windows) || !v.windows.every(isActiveWindow)) return false;
  if (!isThreshold(v.active_threshold_min)) return false;
  if (v.off_hours_threshold_min !== null && !isThreshold(v.off_hours_threshold_min)) return false;
  if (v.muted_until !== undefined) {
    const t = typeof v.muted_until === "string" ? Date.parse(v.muted_until) : NaN;
    if (!(t > now.getTime())) return false;
  }
  if (v.alert_url !== undefined) {
    try {
      const u = new URL(v.alert_url as string);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * A validated activity_schedule as stored: since is the write time,
 * muted_until a Date, and only known fields are kept (it's client input).
 */
export function toStoredSchedule(input: Record<string, unknown>, now: Date): ActivitySchedule {
  const v = input as Omit<ActivitySchedule, "since" | "muted_until"> & { muted_until?: string };
  return {
    timezone: v.timezone,
    windows: v.windows.map(({ days, start, end }) => ({ days, start, end })),
    active_threshold_min: v.active_threshold_min,
    off_hours_threshold_min: v.off_hours_threshold_min,
    ...(v.alert_url ? { alert_url: v.alert_url } : {}),
    ...(v.muted_until ? { muted_until: new Date(v.muted_until) } : {}),
    since: now,
  };
}
