import { MongoServerError, type Db, type ObjectId } from "mongodb";
import type { ActivitySchedule, EndpointDoc, GapAlertDoc, MonitorStatusDoc } from "../types/models.js";
import { evaluateSilence } from "./silence.js";
import { lastSeenAt } from "./activity.js";
import { getCurrentTraceId } from "../observability/tracing.js";
import { timeMongoOp, webhookGapAlertsOpen } from "../observability/metrics.js";

export type GapAction = "fire" | "resolve" | "close" | "none";

export interface GapDecisionInput {
  schedule: ActivitySchedule | undefined;
  now: Date;
  lastSeenAt: Date | null;
  openAlert: Pick<GapAlertDoc, "fired_at"> | null;
}

/**
 * The Gap Alert lifecycle (wayfinder ticket 04) as a pure decision.
 * Resolve only on a delivery that arrived after the alert fired: leaving
 * the Active Window doesn't resolve, so a Gap can't quietly vanish at 18:00.
 */
export function decideGapAction({ schedule, now, lastSeenAt, openAlert }: GapDecisionInput): GapAction {
  if (!schedule) return openAlert ? "close" : "none";
  const silence = evaluateSilence({ now, lastSeenAt, schedule });
  if (silence.muted) return "none";
  if (openAlert) return lastSeenAt && lastSeenAt > openAlert.fired_at ? "resolve" : "none";
  return silence.isGap ? "fire" : "none";
}

/**
 * One tick of the gap monitor. Only evaluates and records state; sending is
 * the outbox's job. Runs inside the worker's gap_monitor.check span.
 */
export async function runGapCheck(db: Db, now: Date, leaderInstance: string): Promise<Record<GapAction, number>> {
  const counts: Record<GapAction, number> = { fire: 0, resolve: 0, close: 0, none: 0 };
  const alerts = db.collection<GapAlertDoc>("gap_alerts");

  {
    const endpoints = await timeMongoOp("endpoints", "gap_check_list", () =>
      db
        .collection<EndpointDoc>("endpoints")
        .find({ activity_schedule: { $exists: true } }, { projection: { slug: 1, activity_schedule: 1 } })
        .toArray(),
    );
    const open = await timeMongoOp("gap_alerts", "gap_check_open", () => alerts.find({ state: "firing" }).toArray());
    const openByEndpoint = new Map(open.map((a) => [a.endpoint_id.toHexString(), a]));
    const traceId = getCurrentTraceId();

    webhookGapAlertsOpen.reset();
    for (const endpoint of endpoints) {
      const id = endpoint._id as ObjectId;
      const openAlert = openByEndpoint.get(id.toHexString()) ?? null;
      openByEndpoint.delete(id.toHexString());
      const seen = await timeMongoOp("deliveries", "last_seen", () => lastSeenAt(db, id));
      const action = decideGapAction({ schedule: endpoint.activity_schedule, now, lastSeenAt: seen, openAlert });
      counts[action]++;

      if (action === "fire") {
        const silence = evaluateSilence({ now, lastSeenAt: seen, schedule: endpoint.activity_schedule! });
        try {
          await timeMongoOp("gap_alerts", "fire", () =>
            alerts.insertOne({
              endpoint_id: id,
              state: "firing",
              fired_at: now,
              last_seen_at_fire: seen,
              silence_s_at_fire: silence.silenceS,
              threshold_period: silence.period,
              silence_threshold_min: silence.thresholdMin!,
              ...(traceId ? { trace_id: traceId } : {}),
              fired_notification: { attempts: 0 },
            }),
          );
        } catch (err) {
          // The partial unique index already holds a firing alert for this
          // endpoint (e.g. a previous leader fired it moments ago): skip.
          if (!(err instanceof MongoServerError && err.code === 11000)) throw err;
          counts.fire--;
          counts.none++;
        }
      } else if (action === "resolve") {
        await timeMongoOp("gap_alerts", "resolve", () =>
          alerts.updateOne(
            { _id: openAlert!._id!, state: "firing" },
            { $set: { state: "resolved", resolved_at: now, resolved_notification: { attempts: 0 } } },
          ),
        );
      }
      if (action === "fire" || (openAlert && action === "none")) {
        webhookGapAlertsOpen.set({ endpoint: endpoint.slug }, 1);
      }
    }

    // Open alerts whose endpoint lost its schedule (or was deleted) close
    // silently: nobody asked to be told about an endpoint they stopped watching.
    for (const orphan of openByEndpoint.values()) {
      await timeMongoOp("gap_alerts", "close", () =>
        alerts.updateOne({ _id: orphan._id!, state: "firing" }, { $set: { state: "closed", closed_at: now } }),
      );
      counts.close++;
    }

    await timeMongoOp("monitor_status", "gap_check_success", () =>
      db
        .collection<MonitorStatusDoc>("monitor_status")
        .updateOne({ _id: "gap_monitor" }, { $set: { last_success_at: now, leader_instance: leaderInstance } }, { upsert: true }),
    );
  }
  return counts;
}
