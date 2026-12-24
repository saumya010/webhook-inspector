import { describe, it, expect } from "vitest";
import { evaluateSilence } from "../src/monitor/silence.js";
import type { ActivitySchedule } from "../src/types/models.js";

// Calendar facts used below (worked out by hand, not by the code under test):
// 2026-12-18 is a Friday, 2026-12-21 a Monday, 2026-12-23 a Wednesday.
// America/New_York: clocks spring forward Sun 2026-03-08 02:00 EST -> 03:00 EDT
// (07:00Z) and fall back Sun 2026-11-01 02:00 EDT -> 01:00 EST (06:00Z).
// Asia/Kolkata is UTC+05:30 all year.

const t = (iso: string) => new Date(iso);
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"] as const;

function schedule(overrides: Partial<ActivitySchedule> = {}): ActivitySchedule {
  return {
    timezone: "UTC",
    windows: [{ days: [...WEEKDAYS], start: "09:00", end: "18:00" }],
    active_threshold_min: 30,
    off_hours_threshold_min: null,
    since: t("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("evaluateSilence — inside and outside Active Windows", () => {
  it("inside a window: no Gap within the active threshold", () => {
    const r = evaluateSilence({ now: t("2026-12-23T10:00:00Z"), lastSeenAt: t("2026-12-23T09:40:00Z"), schedule: schedule() });
    expect(r).toMatchObject({ period: "active", thresholdMin: 30, silenceS: 1200, isGap: false });
  });

  it("inside a window: a Gap once silence exceeds the active threshold", () => {
    const r = evaluateSilence({ now: t("2026-12-23T10:00:00Z"), lastSeenAt: t("2026-12-23T09:20:00Z"), schedule: schedule() });
    expect(r).toMatchObject({ period: "active", silenceS: 2400, isGap: true });
  });

  it("outside with an off-hours threshold: the clock restarts when the window ends", () => {
    const r = evaluateSilence({
      now: t("2026-12-23T20:00:00Z"),
      lastSeenAt: t("2026-12-23T17:55:00Z"),
      schedule: schedule({ off_hours_threshold_min: 720 }),
    });
    expect(r).toMatchObject({ period: "off_hours", thresholdMin: 720, silenceS: 7200, isGap: false });
  });

  it("outside with no off-hours threshold: not monitored", () => {
    const r = evaluateSilence({ now: t("2026-12-23T23:00:00Z"), lastSeenAt: t("2026-12-20T00:00:00Z"), schedule: schedule() });
    expect(r).toMatchObject({ period: "off_hours", thresholdMin: null, isGap: false });
  });
});

describe("evaluateSilence — window shapes", () => {
  const overnightWed = schedule({ windows: [{ days: ["wed"], start: "22:00", end: "06:00" }] });

  it("a window crossing midnight is active late on its own day", () => {
    expect(evaluateSilence({ now: t("2026-12-23T23:30:00Z"), lastSeenAt: null, schedule: overnightWed }).period).toBe("active");
  });

  it("a window crossing midnight is still active early the next day", () => {
    expect(evaluateSilence({ now: t("2026-12-24T05:59:00Z"), lastSeenAt: null, schedule: overnightWed }).period).toBe("active");
  });

  it("a window crossing midnight does not start on days it doesn't list", () => {
    expect(evaluateSilence({ now: t("2026-12-24T23:30:00Z"), lastSeenAt: null, schedule: overnightWed }).period).toBe("off_hours");
  });

  it("overlapping windows union", () => {
    const s = schedule({
      windows: [
        { days: ["wed"], start: "09:00", end: "12:00" },
        { days: ["wed"], start: "11:00", end: "14:00" },
      ],
    });
    expect(evaluateSilence({ now: t("2026-12-23T13:00:00Z"), lastSeenAt: null, schedule: s }).period).toBe("active");
  });

  it("no windows means always active", () => {
    const s = schedule({ windows: [] });
    expect(evaluateSilence({ now: t("2026-12-27T03:00:00Z"), lastSeenAt: null, schedule: s }).period).toBe("active");
  });
});

describe("evaluateSilence — clock restarts", () => {
  it("Monday morning: the clock restarts when the window opens, so no alarm at 09:00", () => {
    const r = evaluateSilence({ now: t("2026-12-21T09:00:00Z"), lastSeenAt: t("2026-12-18T17:55:00Z"), schedule: schedule() });
    expect(r).toMatchObject({ period: "active", silenceS: 0, isGap: false });
  });

  it("Monday morning: a Gap once the active threshold passes after the window opens", () => {
    const r = evaluateSilence({ now: t("2026-12-21T09:31:00Z"), lastSeenAt: t("2026-12-18T17:55:00Z"), schedule: schedule() });
    expect(r).toMatchObject({ silenceS: 31 * 60, isGap: true });
  });

  it("never seen: silence counts from when the schedule was set", () => {
    const s = schedule({ windows: [], since: t("2026-12-23T09:00:00Z") });
    expect(evaluateSilence({ now: t("2026-12-23T09:20:00Z"), lastSeenAt: null, schedule: s }).isGap).toBe(false);
    expect(evaluateSilence({ now: t("2026-12-23T09:40:00Z"), lastSeenAt: null, schedule: s })).toMatchObject({
      silenceS: 2400,
      isGap: true,
    });
  });

  it("while muted: no Gap, reported as muted", () => {
    const s = schedule({ windows: [], muted_until: t("2026-12-23T10:00:00Z") });
    expect(evaluateSilence({ now: t("2026-12-23T09:59:00Z"), lastSeenAt: t("2026-12-23T06:00:00Z"), schedule: s })).toMatchObject({
      muted: true,
      isGap: false,
    });
  });

  it("after a mute ends: the clock restarts at the mute's end", () => {
    const s = schedule({ windows: [], muted_until: t("2026-12-23T10:00:00Z") });
    const at = (iso: string) => evaluateSilence({ now: t(iso), lastSeenAt: t("2026-12-23T06:00:00Z"), schedule: s });
    expect(at("2026-12-23T10:20:00Z")).toMatchObject({ muted: false, silenceS: 1200, isGap: false });
    expect(at("2026-12-23T10:31:00Z").isGap).toBe(true);
  });
});

describe("evaluateSilence — timezones", () => {
  it("New York spring-forward: a window ending inside the skipped hour ends at the jump", () => {
    const s = schedule({
      timezone: "America/New_York",
      windows: [{ days: ["sun"], start: "01:00", end: "02:30" }],
      active_threshold_min: 120,
      off_hours_threshold_min: 30,
    });
    const at = (iso: string) => evaluateSilence({ now: t(iso), lastSeenAt: t("2026-03-08T06:00:00Z"), schedule: s });
    expect(at("2026-03-08T06:59:00Z").period).toBe("active"); // 01:59 EST
    expect(at("2026-03-08T07:00:00Z").period).toBe("off_hours"); // 03:00 EDT
    expect(at("2026-03-08T07:29:00Z")).toMatchObject({ silenceS: 29 * 60, isGap: false });
    expect(at("2026-03-08T07:31:00Z").isGap).toBe(true);
  });

  it("New York fall-back: a window inside the repeated hour matches both times", () => {
    const s = schedule({
      timezone: "America/New_York",
      windows: [{ days: ["sun"], start: "01:30", end: "02:00" }],
      active_threshold_min: 60,
      off_hours_threshold_min: 60,
    });
    const at = (iso: string) => evaluateSilence({ now: t(iso), lastSeenAt: t("2026-11-01T05:00:00Z"), schedule: s });
    expect(at("2026-11-01T05:45:00Z").period).toBe("active"); // 01:45 EDT
    expect(at("2026-11-01T06:15:00Z")).toMatchObject({ period: "off_hours", silenceS: 15 * 60 }); // 01:15 EST, period began 06:00Z
    expect(at("2026-11-01T06:45:00Z")).toMatchObject({ period: "active", silenceS: 15 * 60 }); // 01:45 EST again, began 06:30Z
  });

  it("Kolkata's half-hour offset: 09:00 IST is 03:30Z", () => {
    const s = schedule({ timezone: "Asia/Kolkata" });
    expect(evaluateSilence({ now: t("2026-12-23T03:29:00Z"), lastSeenAt: null, schedule: s }).period).toBe("off_hours");
    expect(evaluateSilence({ now: t("2026-12-23T03:30:00Z"), lastSeenAt: null, schedule: s }).period).toBe("active");
  });
});
