import type { Db, ObjectId } from "mongodb";
import type { DeliveryDoc, EndpointDoc, GapAlertDoc, MonitorStatusDoc } from "../types/models.js";
import { evaluateSilence } from "./silence.js";

/** Last Seen: received_at of the endpoint's newest stored delivery (by_endpoint_recent). */
export async function lastSeenAt(db: Db, endpointId: ObjectId): Promise<Date | null> {
  const newest = await db
    .collection<DeliveryDoc>("deliveries")
    .findOne({ endpoint_id: endpointId }, { sort: { received_at: -1 }, projection: { received_at: 1 } });
  return newest?.received_at ?? null;
}

/**
 * What the gap check sees right now, per monitored endpoint. Backs both
 * GET /api/monitor/endpoints and the MCP tool, and uses the same
 * evaluateSilence as the check, so the view can't disagree with it.
 */
export async function listEndpointActivity(db: Db, now: Date) {
  const endpoints = await db
    .collection<EndpointDoc>("endpoints")
    .find({ activity_schedule: { $exists: true } })
    .sort({ created_at: -1 })
    .limit(500)
    .toArray();
  const openAlerts = await db.collection<GapAlertDoc>("gap_alerts").find({ state: "firing" }).toArray();
  const openByEndpoint = new Map(openAlerts.map((a) => [a.endpoint_id.toHexString(), a]));
  const status = await db.collection<MonitorStatusDoc>("monitor_status").findOne({ _id: "gap_monitor" });

  const rows = await Promise.all(
    endpoints.map(async (e) => {
      const schedule = e.activity_schedule!;
      const seen = await lastSeenAt(db, e._id as ObjectId);
      const s = evaluateSilence({ now, lastSeenAt: seen, schedule });
      const open = openByEndpoint.get((e._id as ObjectId).toHexString());
      return {
        id: e._id?.toString(),
        slug: e.slug,
        name: e.name,
        last_seen_at: seen,
        threshold_period: s.period,
        silence_threshold_min: s.thresholdMin,
        silence_s: s.silenceS,
        is_gap: s.isGap,
        muted_until: schedule.muted_until ?? null,
        open_gap_alert: open ? { id: open._id?.toString(), fired_at: open.fired_at } : null,
      };
    }),
  );
  return {
    endpoints: rows,
    monitor: { last_success_at: status?.last_success_at ?? null, leader_instance: status?.leader_instance ?? null },
  };
}
