import { describe, it, expect } from "vitest";
import { extractOrdering } from "../src/delivery/ordering.js";

const RECEIVED = new Date("2026-12-23T10:00:00.000Z");

describe("extractOrdering", () => {
  it("returns nothing when the endpoint has no ordering config", () => {
    expect(extractOrdering(undefined, {}, { id: "x" }, RECEIVED)).toBeUndefined();
  });

  it("stripe preset: keys on data.object.id and falls back to received_at, marked as such", () => {
    const body = { id: "evt_1", created: 1766484000, data: { object: { id: "sub_123" } } };
    expect(extractOrdering({ preset: "stripe" }, {}, body, RECEIVED)).toEqual({
      key: "sub_123",
      occurred_at: RECEIVED,
      occurred_at_source: "received",
    });
  });

  it("shopify preset: keys on body id and reads X-Shopify-Triggered-At", () => {
    const r = extractOrdering(
      { preset: "shopify" },
      { "x-shopify-triggered-at": "2026-12-23T09:59:58.123Z" },
      { id: 4501 },
      RECEIVED,
    );
    expect(r).toEqual({
      key: "4501",
      occurred_at: new Date("2026-12-23T09:59:58.123Z"),
      occurred_at_source: "provider",
    });
  });

  it("explicit config: unix-seconds occurred-at from a body path", () => {
    const r = extractOrdering(
      { key: { from: "body", name_or_path: "order.id" }, occurred_at: { from: "body", name_or_path: "order.updated" } },
      {},
      { order: { id: "o_1", updated: 1766483990 } },
      RECEIVED,
    );
    expect(r?.occurred_at).toEqual(new Date(1766483990 * 1000));
    expect(r?.occurred_at_source).toBe("provider");
  });

  it("an unparseable occurred-at falls back to received_at", () => {
    const r = extractOrdering(
      { key: { from: "header", name_or_path: "X-Obj" }, occurred_at: { from: "header", name_or_path: "x-when" } },
      { "x-obj": "a", "x-when": "not a date" },
      {},
      RECEIVED,
    );
    expect(r).toEqual({ key: "a", occurred_at: RECEIVED, occurred_at_source: "received" });
  });

  it("returns nothing when the configured key is missing from the event", () => {
    expect(extractOrdering({ preset: "stripe" }, {}, { id: "evt_1" }, RECEIVED)).toBeUndefined();
  });
});
