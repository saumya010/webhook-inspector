import type { ObjectId } from "mongodb";

export type VerificationScheme = "stripe" | "github" | "generic_hmac";

export type EventIdSource =
  | { from: "header"; name: string }
  | { from: "body"; path: string } // dot path into the parsed JSON body
  | { from: "none" }; // dedup disabled: every request is stored

export interface OrderingField {
  from: "header" | "body";
  name_or_path: string;
}

// A preset is chosen explicitly; an endpoint without `ordering` gets no
// ordering headers at all (today's behaviour).
export type OrderingConfig =
  | { preset: "stripe" | "shopify" }
  | { key: OrderingField; occurred_at?: OrderingField };

export interface DeliveryOrdering {
  key: string;
  occurred_at: Date;
  occurred_at_source: "provider" | "received";
}

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface ActiveWindow {
  days: Weekday[];
  start: string; // "HH:MM", endpoint-local wall clock
  end: string; // "HH:MM"; earlier than start = crosses midnight
}

// Opt-in gap monitoring (GLOSSARY: Activity Schedule). Absent = not monitored.
export interface ActivitySchedule {
  timezone: string; // IANA
  windows: ActiveWindow[]; // empty = always active; overlaps union
  active_threshold_min: number;
  off_hours_threshold_min: number | null; // null = not monitored off-hours
  alert_url?: string; // overrides GAP_ALERT_URL
  muted_until?: Date;
  since: Date; // server-set on every write; silence never counts from before it
}

export type IdempotencySource = "event_id" | "body_hash" | "none";

export interface EndpointDoc {
  _id?: ObjectId;
  name: string;
  slug: string;
  provider: VerificationScheme;
  verification: {
    scheme: VerificationScheme;
    secret_ref: string;
    tolerance_s: number;
  };
  // Where this endpoint's Event ID lives; absent = the scheme's default.
  event_id_source?: EventIdSource;
  ordering?: OrderingConfig;
  activity_schedule?: ActivitySchedule;
  // signing_secret_ref names an env var holding the Standard Webhooks secret
  // used to sign forwards to that destination; absent = unsigned.
  destinations: Array<{ url: string; enabled: boolean; signing_secret_ref?: string }>;
  retry_policy: {
    max_attempts: number;
    backoff_base_ms: number;
    backoff_factor: number;
    max_backoff_ms: number;
  };
  created_at: Date;
  updated_at: Date;
}

export type DeliveryStatus =
  | "received"
  | "queued"
  | "delivering"
  | "delivered"
  | "failed"
  | "dead";

export type VerificationStatus = "passed" | "failed" | "skipped";
export type AttemptClassification = "success" | "retryable" | "permanent";

export interface DeliveryAttempt {
  n: number;
  started_at: Date;
  finished_at: Date | null;
  destination_url: string;
  response_status: number | null;
  response_time_ms: number | null;
  error: { type: string; message: string } | null;
  classification: AttemptClassification | null;
}

export const MAX_EMBEDDED_ATTEMPTS = 20;

export interface DeliveryDoc {
  _id?: ObjectId;
  endpoint_id: ObjectId;
  idempotency_key: string;
  // How the key was derived; absent on deliveries stored before this field existed.
  idempotency_source?: IdempotencySource;
  ordering?: DeliveryOrdering;

  received_at: Date;

  request: {
    headers: Record<string, string>;
    body_raw: string;
    body_parsed: unknown;
    size_bytes: number;
    source_ip: string;
  };

  verification: {
    status: VerificationStatus;
    scheme: VerificationScheme | null;
    failure_reason: string | null;
    verified_at: Date | null;
  };

  status: DeliveryStatus;

  attempts: DeliveryAttempt[];
  attempt_count: number;

  claimed_at: Date | null;
  next_retry_at: Date | null;
  trace_id: string | null;
  expires_at: Date;
}

// Overflow collection for attempts beyond MAX_EMBEDDED_ATTEMPTS — see §5.4.
export interface DeliveryAttemptOverflowDoc {
  _id?: ObjectId;
  delivery_id: ObjectId;
  attempt: DeliveryAttempt;
}

// Outbox state for one notification of a Gap Alert (wayfinder ticket 05).
export interface NotificationState {
  sent_at?: Date;
  attempts: number;
  last_error?: string;
  abandoned_at?: Date;
}

// GLOSSARY: Gap Alert. At most one "firing" per endpoint (ADR 0001).
export interface GapAlertDoc {
  _id?: ObjectId;
  endpoint_id: ObjectId;
  state: "firing" | "resolved" | "closed";
  fired_at: Date;
  resolved_at?: Date;
  closed_at?: Date;
  last_seen_at_fire: Date | null;
  silence_s_at_fire: number;
  threshold_period: "active" | "off_hours";
  silence_threshold_min: number;
  trace_id?: string;
  fired_notification: NotificationState;
  resolved_notification?: NotificationState;
}

// Single doc (_id "gap_monitor") the leader writes after each successful check.
export interface MonitorStatusDoc {
  _id: string;
  last_success_at: Date;
  leader_instance: string;
}
