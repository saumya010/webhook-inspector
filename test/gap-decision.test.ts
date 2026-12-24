import { describe, it, expect } from "vitest";
import { decideGapAction } from "../src/monitor/gap-check.js";
import type { ActivitySchedule } from "../src/types/models.js";

const t = (iso: string) => new Date(iso);
const alwaysActive30: ActivitySchedule = {
  timezone: "UTC",
  windows: [],
  active_threshold_min: 30,
  off_hours_threshold_min: null,
  since: t("2026-01-01T00:00:00Z"),
};
const NOW = t("2026-12-23T10:00:00Z");

describe("decideGapAction", () => {
  it("fires when silence passes the threshold and no alert is open", () => {
    expect(decideGapAction({ schedule: alwaysActive30, now: NOW, lastSeenAt: t("2026-12-23T09:00:00Z"), openAlert: null })).toBe("fire");
  });

  it("does nothing inside the threshold", () => {
    expect(decideGapAction({ schedule: alwaysActive30, now: NOW, lastSeenAt: t("2026-12-23T09:45:00Z"), openAlert: null })).toBe("none");
  });

  it("does not fire twice while an alert is open and nothing has arrived", () => {
    const openAlert = { fired_at: t("2026-12-23T09:31:00Z") };
    expect(decideGapAction({ schedule: alwaysActive30, now: NOW, lastSeenAt: t("2026-12-23T09:00:00Z"), openAlert })).toBe("none");
  });

  it("resolves once a delivery arrives after the alert fired", () => {
    const openAlert = { fired_at: t("2026-12-23T09:31:00Z") };
    expect(decideGapAction({ schedule: alwaysActive30, now: NOW, lastSeenAt: t("2026-12-23T09:50:00Z"), openAlert })).toBe("resolve");
  });

  it("leaving the Active Window does not resolve", () => {
    const officeHours = { ...alwaysActive30, windows: [{ days: ["wed" as const], start: "09:00", end: "09:45" }] };
    const openAlert = { fired_at: t("2026-12-23T09:31:00Z") };
    expect(decideGapAction({ schedule: officeHours, now: NOW, lastSeenAt: t("2026-12-23T08:00:00Z"), openAlert })).toBe("none");
  });

  it("closes silently when the schedule is removed", () => {
    expect(decideGapAction({ schedule: undefined, now: NOW, lastSeenAt: null, openAlert: { fired_at: NOW } })).toBe("close");
  });

  it("while muted: neither fires nor resolves", () => {
    const muted = { ...alwaysActive30, muted_until: t("2026-12-23T11:00:00Z") };
    expect(decideGapAction({ schedule: muted, now: NOW, lastSeenAt: t("2026-12-23T08:00:00Z"), openAlert: null })).toBe("none");
    expect(
      decideGapAction({ schedule: muted, now: NOW, lastSeenAt: t("2026-12-23T09:50:00Z"), openAlert: { fired_at: t("2026-12-23T09:00:00Z") } }),
    ).toBe("none");
  });
});
