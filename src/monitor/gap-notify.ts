import type { Db, ObjectId } from "mongodb";
import type { AttemptClassification, EndpointDoc, GapAlertDoc, NotificationState } from "../types/models.js";
import { buildForwardHeaders } from "../delivery/forward-headers.js";
import { sendDelivery } from "../delivery/send.js";
import { classifyAttempt } from "../delivery/retry.js";
import { withSpan } from "../observability/tracing.js";
import { timeMongoOp, webhookGapAlertNotificationsTotal } from "../observability/metrics.js";

export type NotificationType = "fired" | "resolved";
type EndpointRef = Pick<EndpointDoc, "slug" | "name"> & { _id?: ObjectId | undefined };

const ABANDON_AFTER_MS = 24 * 3600_000;
const MAX_CONCURRENT_SENDS = 5;

/** The alert contract (SPEC B3). The same alert always yields the same body. */
export function buildGapAlertPayload(alert: GapAlertDoc, endpoint: EndpointRef, type: NotificationType) {
  const resolvedAt = type === "resolved" ? (alert.resolved_at ?? null) : null;
  const gapDurationS =
    alert.silence_s_at_fire + (resolvedAt ? Math.round((resolvedAt.getTime() - alert.fired_at.getTime()) / 1000) : 0);
  const minutes = Math.round(gapDurationS / 60);
  const period = alert.threshold_period === "active" ? "active hours" : "off-hours";
  return {
    type: `gap_alert.${type}`,
    id: alert._id!.toHexString(),
    occurred_at: (resolvedAt ?? alert.fired_at).toISOString(),
    endpoint: { id: endpoint._id?.toHexString(), slug: endpoint.slug, name: endpoint.name },
    last_seen_at: alert.last_seen_at_fire?.toISOString() ?? null,
    threshold_period: alert.threshold_period,
    silence_threshold_min: alert.silence_threshold_min,
    fired_at: alert.fired_at.toISOString(),
    resolved_at: resolvedAt?.toISOString() ?? null,
    gap_duration_s: gapDurationS,
    text:
      type === "fired"
        ? `⚠️ ${endpoint.slug}: no webhooks for ${minutes} min (threshold ${alert.silence_threshold_min}, ${period})`
        : `✅ ${endpoint.slug}: webhooks arriving again after ${minutes} min of silence`,
  };
}

/**
 * One send's effect on a notification's outbox state. Retryable failures
 * stay pending for the next tick; a permanent 4xx won't fix itself, so it's
 * abandoned at once; anything still failing after 24h is abandoned too.
 */
export function nextNotificationState(
  state: NotificationState,
  outcome: AttemptClassification,
  error: string | null,
  createdAt: Date,
  now: Date,
): NotificationState {
  const attempts = state.attempts + 1;
  if (outcome === "success") return { attempts, sent_at: now };
  const expired = now.getTime() - createdAt.getTime() >= ABANDON_AFTER_MS;
  return {
    attempts,
    ...(error ? { last_error: error } : {}),
    ...(outcome === "permanent" || expired ? { abandoned_at: now } : {}),
  };
}

const pendingFilter = (field: string) => ({
  [field]: { $exists: true },
  [`${field}.sent_at`]: { $exists: false },
  [`${field}.abandoned_at`]: { $exists: false },
});
const settledFilter = (field: string) => ({
  $or: [{ [`${field}.sent_at`]: { $exists: true } }, { [`${field}.abandoned_at`]: { $exists: true } }],
});

/**
 * The outbox (wayfinder ticket 05): sends every pending notification once
 * per tick, at least once overall. Resolved goes only after Fired was sent
 * or abandoned, so a receiver never sees "resolved" for a Gap it never
 * heard about. Closed alerts are never notified.
 */
export async function sendPendingNotifications(db: Db, now: Date): Promise<void> {
  const alerts = db.collection<GapAlertDoc>("gap_alerts");
  for (const type of ["fired", "resolved"] as const) {
    const field = `${type}_notification`;
    const filter =
      type === "fired"
        ? { state: { $in: ["firing", "resolved"] }, ...pendingFilter(field) }
        : { state: "resolved", ...pendingFilter(field), ...settledFilter("fired_notification") };
    const due = await timeMongoOp("gap_alerts", `pending_${type}`, () =>
      alerts.find(filter as object).limit(100).toArray(),
    );
    for (let i = 0; i < due.length; i += MAX_CONCURRENT_SENDS) {
      await Promise.all(due.slice(i, i + MAX_CONCURRENT_SENDS).map((alert) => notifyOne(db, alert, type)));
    }
  }
}

async function notifyOne(db: Db, alert: GapAlertDoc, type: NotificationType): Promise<void> {
  // Each send's own time: a tick's sends can run long behind slow targets,
  // and webhook-timestamp must be fresh for the receiver's tolerance check.
  const now = new Date();
  await withSpan("gap_alert.notify", async (span) => {
    span.setAttribute("gap_alert.id", alert._id!.toHexString());
    span.setAttribute("gap_alert.notification", type);
    const field = `${type}_notification` as const;
    const state = alert[field] as NotificationState;
    const createdAt = type === "fired" ? alert.fired_at : (alert.resolved_at ?? alert.fired_at);

    const endpoint = await timeMongoOp("endpoints", "gap_notify_endpoint", () =>
      db
        .collection<EndpointDoc>("endpoints")
        .findOne({ _id: alert.endpoint_id }, { projection: { slug: 1, name: 1, activity_schedule: 1 } }),
    );
    const url = endpoint?.activity_schedule?.alert_url ?? process.env.GAP_ALERT_URL;

    let next: NotificationState;
    let outcome: string;
    if (!endpoint || !url) {
      // Recorded but undeliverable: no point retrying for 24h with nowhere to send.
      console.warn(`Gap alert ${alert._id}: no alert_url or GAP_ALERT_URL set; ${type} notification not sent`);
      next = { attempts: state.attempts, last_error: "no alert target configured", abandoned_at: now };
      outcome = "no_target";
    } else {
      const body = JSON.stringify(buildGapAlertPayload(alert, endpoint, type));
      const secret = process.env.GAP_ALERT_SIGNING_SECRET;
      const headers = buildForwardHeaders({
        // Notification id: stable across resends, so a receiver can dedupe.
        deliveryId: `${alert._id!.toHexString()}.${type}`,
        originalHeaders: {},
        body,
        ...(secret ? { secret } : {}),
        now,
      });
      const result = await sendDelivery(url, body, headers);
      const classification = classifyAttempt(result);
      const error =
        classification === "success" ? null : (result.errorMessage ?? `HTTP ${result.httpStatus ?? "no response"}`);
      next = nextNotificationState(state, classification, error, createdAt, now);
      outcome = next.sent_at ? "sent" : next.abandoned_at ? "abandoned" : "retry";
    }
    webhookGapAlertNotificationsTotal.inc({ type, outcome });
    await timeMongoOp("gap_alerts", "notification_state", () =>
      db.collection<GapAlertDoc>("gap_alerts").updateOne({ _id: alert._id! }, { $set: { [field]: next } }),
    );
  });
}
