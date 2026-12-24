import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import { buildGapAlertPayload, nextNotificationState } from "../src/monitor/gap-notify.js";
import type { GapAlertDoc } from "../src/types/models.js";

const t = (iso: string) => new Date(iso);
const alertId = new ObjectId("6b2c6612b7d185502cd7c424");
const endpoint = { _id: new ObjectId("6b2c64c87d8b07946867e833"), slug: "stripe-billing", name: "Stripe billing" };
const firing: GapAlertDoc = {
  _id: alertId,
  endpoint_id: endpoint._id,
  state: "firing",
  fired_at: t("2026-12-23T10:47:00Z"),
  last_seen_at_fire: t("2026-12-23T10:00:00Z"),
  silence_s_at_fire: 47 * 60,
  threshold_period: "active",
  silence_threshold_min: 30,
  fired_notification: { attempts: 0 },
};

describe("buildGapAlertPayload", () => {
  it("fired: matches the contract in SPEC B3", () => {
    expect(buildGapAlertPayload(firing, endpoint, "fired", t("2026-12-23T10:47:05Z"))).toEqual({
      type: "gap_alert.fired",
      id: "6b2c6612b7d185502cd7c424",
      occurred_at: "2026-12-23T10:47:00.000Z",
      endpoint: { id: "6b2c64c87d8b07946867e833", slug: "stripe-billing", name: "Stripe billing" },
      last_seen_at: "2026-12-23T10:00:00.000Z",
      threshold_period: "active",
      silence_threshold_min: 30,
      fired_at: "2026-12-23T10:47:00.000Z",
      resolved_at: null,
      gap_duration_s: 2820,
      text: "⚠️ stripe-billing: no webhooks for 47 min (threshold 30, active hours)",
    });
  });

  it("resolved: the gap ran from Last Seen to resolution", () => {
    const resolved = { ...firing, state: "resolved" as const, resolved_at: t("2026-12-23T11:30:00Z") };
    expect(buildGapAlertPayload(resolved, endpoint, "resolved", t("2026-12-23T11:30:02Z"))).toMatchObject({
      type: "gap_alert.resolved",
      occurred_at: "2026-12-23T11:30:00.000Z",
      resolved_at: "2026-12-23T11:30:00.000Z",
      gap_duration_s: 90 * 60,
      text: "✅ stripe-billing: webhooks arriving again after 90 min of silence",
    });
  });

  it("never-seen endpoint: last_seen_at is null, text says so", () => {
    const never = { ...firing, last_seen_at_fire: null, threshold_period: "off_hours" as const, silence_threshold_min: 720 };
    expect(buildGapAlertPayload(never, endpoint, "fired", t("2026-12-23T10:47:05Z"))).toMatchObject({
      last_seen_at: null,
      text: "⚠️ stripe-billing: no webhooks for 47 min (threshold 720, off-hours)",
    });
  });
});

describe("nextNotificationState", () => {
  const created = t("2026-12-23T10:47:00Z");
  const now = t("2026-12-23T10:48:00Z");

  it("2xx: sent", () => {
    expect(nextNotificationState({ attempts: 0 }, "success", null, created, now)).toEqual({ attempts: 1, sent_at: now });
  });

  it("retryable: stays pending with the error, retried next tick", () => {
    expect(nextNotificationState({ attempts: 2 }, "retryable", "HTTP 503", created, now)).toEqual({
      attempts: 3,
      last_error: "HTTP 503",
    });
  });

  it("permanent 4xx: abandoned at once", () => {
    expect(nextNotificationState({ attempts: 0 }, "permanent", "HTTP 404", created, now)).toEqual({
      attempts: 1,
      last_error: "HTTP 404",
      abandoned_at: now,
    });
  });

  it("retryable past 24h: abandoned", () => {
    const later = t("2026-12-24T10:47:01Z");
    expect(nextNotificationState({ attempts: 1400 }, "retryable", "timeout", created, later)).toMatchObject({
      abandoned_at: later,
    });
  });
});
