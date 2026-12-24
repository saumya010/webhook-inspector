import { describe, it, expect } from "vitest";
import { validateEndpointConfig, effectiveConfig, toStoredSchedule } from "../src/endpoints/config.js";

describe("validateEndpointConfig — event_id_source", () => {
  it("accepts a body without the new fields", () => {
    expect(validateEndpointConfig({ name: "x" })).toBeNull();
  });

  it.each([
    [{ from: "header", name: "webhook-id" }],
    [{ from: "body", path: "data.object.id" }],
    [{ from: "none" }],
  ])("accepts %j", (source) => {
    expect(validateEndpointConfig({ event_id_source: source })).toBeNull();
  });

  it.each([
    ["unknown from", { from: "query", name: "id" }],
    ["header without a name", { from: "header" }],
    ["empty path", { from: "body", path: "" }],
    ["path starting with $ (Mongo operator injection)", { from: "body", path: "$where" }],
    ["name over 256 chars", { from: "header", name: "h".repeat(257) }],
    ["not an object", "webhook-id"],
  ])("rejects %s", (_label, source) => {
    expect(validateEndpointConfig({ event_id_source: source })).toEqual({
      error: "invalid_event_id_source",
      field: "event_id_source",
    });
  });
});

describe("effectiveConfig", () => {
  it("shows the scheme default when nothing is configured", () => {
    expect(effectiveConfig({ verification: { scheme: "github" } })).toMatchObject({
      event_id_source: { from: "header", name: "x-github-delivery" },
      event_id_source_is_default: true,
    });
  });

  it("shows the configured source when set", () => {
    expect(
      effectiveConfig({ verification: { scheme: "stripe" }, event_id_source: { from: "none" } }),
    ).toMatchObject({ event_id_source: { from: "none" }, event_id_source_is_default: false });
  });
});

describe("validateEndpointConfig — destinations[].signing_secret_ref", () => {
  it("accepts destinations with and without a signing secret ref", () => {
    expect(
      validateEndpointConfig({
        destinations: [
          { url: "https://a.example/hook", enabled: true },
          { url: "https://b.example/hook", enabled: true, signing_secret_ref: "DEST_SECRET_B" },
        ],
      }),
    ).toBeNull();
  });

  it.each([["empty", ""], ["not a string", 42], ["too long", "S".repeat(257)]])(
    "rejects a signing_secret_ref that is %s",
    (_label, ref) => {
      expect(
        validateEndpointConfig({ destinations: [{ url: "https://a.example", enabled: true, signing_secret_ref: ref }] }),
      ).toEqual({ error: "invalid_signing_secret_ref", field: "destinations" });
    },
  );
});

describe("validateEndpointConfig — ordering", () => {
  it.each([
    [{ preset: "stripe" }],
    [{ preset: "shopify" }],
    [{ key: { from: "body", name_or_path: "order.id" } }],
    [{ key: { from: "header", name_or_path: "x-obj" }, occurred_at: { from: "body", name_or_path: "updated_at" } }],
  ])("accepts %j", (ordering) => {
    expect(validateEndpointConfig({ ordering })).toBeNull();
  });

  it.each([
    ["unknown preset", { preset: "github" }],
    ["missing key", { occurred_at: { from: "body", name_or_path: "t" } }],
    ["bad from", { key: { from: "query", name_or_path: "id" } }],
    ["$ path", { key: { from: "body", name_or_path: "$gt" } }],
    ["bad occurred_at", { key: { from: "body", name_or_path: "id" }, occurred_at: { from: "body" } }],
  ])("rejects %s", (_label, ordering) => {
    expect(validateEndpointConfig({ ordering })).toEqual({ error: "invalid_ordering", field: "ordering" });
  });
});

describe("effectiveConfig — ordering", () => {
  it("expands a chosen preset", () => {
    expect(effectiveConfig({ verification: { scheme: "stripe" }, ordering: { preset: "stripe" } }).ordering).toEqual({
      key: { from: "body", name_or_path: "data.object.id" },
    });
  });

  it("is null when ordering is not configured, even for Stripe", () => {
    expect(effectiveConfig({ verification: { scheme: "stripe" } }).ordering).toBeNull();
  });
});

describe("validateEndpointConfig — clearing and names", () => {
  it.each(["event_id_source", "ordering"])("accepts null for %s, meaning clear it", (field) => {
    expect(validateEndpointConfig({ [field]: null })).toBeNull();
  });

  it("rejects a header name starting with $", () => {
    expect(validateEndpointConfig({ event_id_source: { from: "header", name: "$id" } })).toEqual({
      error: "invalid_event_id_source",
      field: "event_id_source",
    });
  });

  it("rejects a signing_secret_ref starting with $", () => {
    expect(
      validateEndpointConfig({ destinations: [{ url: "https://a.example", enabled: true, signing_secret_ref: "$X" }] }),
    ).toEqual({ error: "invalid_signing_secret_ref", field: "destinations" });
  });
});

describe("validateEndpointConfig — activity_schedule", () => {
  const NOW = new Date("2026-12-23T10:00:00Z");
  const valid = {
    timezone: "Asia/Kolkata",
    windows: [{ days: ["mon", "fri"], start: "09:00", end: "18:00" }],
    active_threshold_min: 30,
    off_hours_threshold_min: null,
  };

  it.each([
    ["a full schedule", valid],
    ["no windows (always active)", { ...valid, windows: [] }],
    ["a window crossing midnight", { ...valid, windows: [{ days: ["wed"], start: "22:00", end: "06:00" }] }],
    ["an off-hours threshold", { ...valid, off_hours_threshold_min: 720 }],
    ["a future mute and an https alert URL", { ...valid, muted_until: "2026-12-24T00:00:00Z", alert_url: "https://hooks.example/x" }],
    ["null (clear)", null],
  ])("accepts %s", (_label, activity_schedule) => {
    expect(validateEndpointConfig({ activity_schedule }, NOW)).toBeNull();
  });

  it.each([
    ["unknown timezone", { ...valid, timezone: "Mars/Olympus" }],
    ["hour 24", { ...valid, windows: [{ days: ["mon"], start: "24:00", end: "09:00" }] }],
    ["bad time format", { ...valid, windows: [{ days: ["mon"], start: "9:00", end: "18:00" }] }],
    ["start equal to end", { ...valid, windows: [{ days: ["mon"], start: "09:00", end: "09:00" }] }],
    ["unknown day", { ...valid, windows: [{ days: ["funday"], start: "09:00", end: "18:00" }] }],
    ["no days", { ...valid, windows: [{ days: [], start: "09:00", end: "18:00" }] }],
    ["threshold below 5", { ...valid, active_threshold_min: 4 }],
    ["fractional threshold", { ...valid, active_threshold_min: 7.5 }],
    ["off-hours threshold below 5", { ...valid, off_hours_threshold_min: 1 }],
    ["mute in the past", { ...valid, muted_until: "2026-12-23T09:00:00Z" }],
    ["non-http alert URL", { ...valid, alert_url: "ftp://x.example" }],
    ["client-supplied since", { ...valid, since: "2026-01-01T00:00:00Z" }],
    ["missing timezone", { ...valid, timezone: undefined }],
  ])("rejects %s", (_label, activity_schedule) => {
    expect(validateEndpointConfig({ activity_schedule }, NOW)).toEqual({
      error: "invalid_activity_schedule",
      field: "activity_schedule",
    });
  });
});

describe("toStoredSchedule", () => {
  it("stamps since with the write time and turns muted_until into a Date", () => {
    const now = new Date("2026-12-23T10:00:00Z");
    const stored = toStoredSchedule(
      { timezone: "UTC", windows: [], active_threshold_min: 30, off_hours_threshold_min: null, muted_until: "2026-12-24T00:00:00Z" },
      now,
    );
    expect(stored.since).toEqual(now);
    expect(stored.muted_until).toEqual(new Date("2026-12-24T00:00:00Z"));
  });
});

describe("toStoredSchedule — only known fields", () => {
  it("drops keys the schema doesn't define", () => {
    const stored = toStoredSchedule(
      { timezone: "UTC", windows: [], active_threshold_min: 30, off_hours_threshold_min: null, $where: "x", extra: 1 },
      new Date("2026-12-23T10:00:00Z"),
    );
    expect(Object.keys(stored).sort()).toEqual(
      ["active_threshold_min", "off_hours_threshold_min", "since", "timezone", "windows"].sort(),
    );
  });

  it("keeps only days/start/end in each window", () => {
    const stored = toStoredSchedule(
      { timezone: "UTC", windows: [{ days: ["mon"], start: "09:00", end: "17:00", note: "x" }], active_threshold_min: 30, off_hours_threshold_min: null },
      new Date("2026-12-23T10:00:00Z"),
    );
    expect(stored.windows).toEqual([{ days: ["mon"], start: "09:00", end: "17:00" }]);
  });
});
