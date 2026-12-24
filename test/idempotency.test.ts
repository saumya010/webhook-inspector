import { describe, it, expect } from "vitest";
import { deriveIdempotencyKey } from "../src/verification/idempotency.js";

describe("deriveIdempotencyKey", () => {
  it("stripe: keys on the event id, stable across header/body noise", () => {
    const key1 = deriveIdempotencyKey({
      scheme: "stripe",
      slug: "stripe-test",
      rawBody: '{"id":"evt_123","type":"a"}',
      headers: { "x-request-id": "req_1" },
      parsedBody: { id: "evt_123", type: "a" },
    }).key;
    const key2 = deriveIdempotencyKey({
      scheme: "stripe",
      slug: "stripe-test",
      rawBody: '{"id":"evt_123","type":"a","extra":"noise"}',
      headers: { "x-request-id": "req_2" }, // different header, same event id
      parsedBody: { id: "evt_123", type: "a", extra: "noise" },
    }).key;
    expect(key1).toBe("stripe:evt_123");
    expect(key1).toBe(key2);
  });

  it("stripe: falls back to a body hash when id is absent", () => {
    const key = deriveIdempotencyKey({
      scheme: "stripe",
      slug: "stripe-test",
      rawBody: '{"type":"a"}',
      headers: {},
      parsedBody: { type: "a" },
    }).key;
    expect(key).toMatch(/^stripe:body:[0-9a-f]{64}$/);
  });

  it("github: keys on X-GitHub-Delivery header", () => {
    const key = deriveIdempotencyKey({
      scheme: "github",
      slug: "gh-test",
      rawBody: '{"action":"opened"}',
      headers: { "x-github-delivery": "abc-123" },
      parsedBody: { action: "opened" },
    }).key;
    expect(key).toBe("github:abc-123");
  });

  it("generic_hmac: two distinct payloads produce distinct keys", () => {
    const key1 = deriveIdempotencyKey({
      scheme: "generic_hmac",
      slug: "generic-test",
      rawBody: '{"a":1}',
      headers: { "x-webhook-timestamp": "1000" },
      parsedBody: { a: 1 },
    }).key;
    const key2 = deriveIdempotencyKey({
      scheme: "generic_hmac",
      slug: "generic-test",
      rawBody: '{"a":2}',
      headers: { "x-webhook-timestamp": "1000" },
      parsedBody: { a: 2 },
    }).key;
    expect(key1).not.toBe(key2);
  });

  it("generic_hmac: identical payload + timestamp produces the same key (true replay)", () => {
    const input = {
      scheme: "generic_hmac" as const,
      slug: "generic-test",
      rawBody: '{"a":1}',
      headers: { "x-webhook-timestamp": "1000" },
      parsedBody: { a: 1 },
    };
    expect(deriveIdempotencyKey(input).key).toBe(deriveIdempotencyKey({ ...input }).key);
  });

  it("generic_hmac: a retry re-signed with a fresh timestamp keeps the key when webhook-id is present", () => {
    const attempt = (ts: string) =>
      deriveIdempotencyKey({
        scheme: "generic_hmac",
        slug: "generic-test",
        rawBody: '{"a":1}',
        headers: { "webhook-id": "msg_123", "x-webhook-timestamp": ts },
        parsedBody: { a: 1 },
      });
    expect(attempt("1000")).toEqual({ key: "generic:msg_123", source: "event_id" });
    expect(attempt("1060")).toEqual(attempt("1000"));
  });

  it("fallback body hash ignores the signature timestamp, so a re-signed retry without an event id still dedupes", () => {
    const attempt = (ts: string) =>
      deriveIdempotencyKey({
        scheme: "generic_hmac",
        slug: "generic-test",
        rawBody: '{"a":1}',
        headers: { "x-webhook-timestamp": ts },
        parsedBody: { a: 1 },
      });
    expect(attempt("1000").source).toBe("body_hash");
    expect(attempt("1000").key).toMatch(/^generic:body:[0-9a-f]{64}$/);
    expect(attempt("1060")).toEqual(attempt("1000"));
  });

  it("fallback body hash still separates endpoints (slug is hashed in)", () => {
    const forSlug = (slug: string) =>
      deriveIdempotencyKey({ scheme: "generic_hmac", slug, rawBody: '{"a":1}', headers: {}, parsedBody: { a: 1 } }).key;
    expect(forSlug("one")).not.toBe(forSlug("two"));
  });

  describe("configured event_id_source", () => {
    const base = {
      scheme: "generic_hmac" as const,
      slug: "cfg",
      rawBody: '{"data":{"event_id":"e_9","n":7}}',
      parsedBody: { data: { event_id: "e_9", n: 7 } },
    };

    it("reads a named header", () => {
      const r = deriveIdempotencyKey({ ...base, headers: { "x-event-id": "abc" }, eventIdSource: { from: "header", name: "X-Event-Id" } });
      expect(r).toEqual({ key: "generic:abc", source: "event_id" });
    });

    it("reads a body dot path", () => {
      const r = deriveIdempotencyKey({ ...base, headers: {}, eventIdSource: { from: "body", path: "data.event_id" } });
      expect(r).toEqual({ key: "generic:e_9", source: "event_id" });
    });

    it("overrides the scheme default", () => {
      const r = deriveIdempotencyKey({
        scheme: "stripe", slug: "s", rawBody: '{"id":"evt_1","data":{"object":{"id":"in_1"}}}', headers: {},
        parsedBody: { id: "evt_1", data: { object: { id: "in_1" } } },
        eventIdSource: { from: "body", path: "data.object.id" },
      });
      expect(r.key).toBe("stripe:in_1");
    });

    it("falls back to the body hash (not the scheme default) when the configured source is absent", () => {
      const r = deriveIdempotencyKey({ ...base, headers: { "webhook-id": "msg_1" }, eventIdSource: { from: "header", name: "x-event-id" } });
      expect(r.source).toBe("body_hash");
      expect(r.key).toMatch(/^generic:body:/);
    });

    it("none: every request gets a unique key", () => {
      const a = deriveIdempotencyKey({ ...base, headers: {}, eventIdSource: { from: "none" } });
      const b = deriveIdempotencyKey({ ...base, headers: {}, eventIdSource: { from: "none" } });
      expect(a.source).toBe("none");
      expect(a.key).toMatch(/^generic:none:[0-9a-f]{24}$/);
      expect(a.key).not.toBe(b.key);
    });

    it("stringifies a numeric id", () => {
      const r = deriveIdempotencyKey({ ...base, headers: {}, eventIdSource: { from: "body", path: "data.n" } });
      expect(r.key).toBe("generic:7");
    });

    it.each([
      ["empty string", ""],
      ["null", null],
      ["object", { x: 1 }],
      ["array", [1]],
    ])("treats an %s id as absent", (_label, value) => {
      const r = deriveIdempotencyKey({
        ...base, headers: {}, rawBody: "{}", parsedBody: { data: { event_id: value } },
        eventIdSource: { from: "body", path: "data.event_id" },
      });
      expect(r.source).toBe("body_hash");
    });

    it("hashes an id longer than 256 characters instead of storing it", () => {
      const long = "x".repeat(300);
      const r = deriveIdempotencyKey({ ...base, headers: { "x-event-id": long }, eventIdSource: { from: "header", name: "x-event-id" } });
      expect(r.source).toBe("event_id");
      expect(r.key).toMatch(/^generic:[0-9a-f]{64}$/);
    });
  });
});
