import { describe, it, expect } from "vitest";
import { validateEndpointConfig, effectiveConfig } from "../src/endpoints/config.js";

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
