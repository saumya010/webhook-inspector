import { describe, it, expect } from "vitest";
import { buildForwardHeaders } from "../src/delivery/forward-headers.js";

const NOW = new Date("2026-12-23T10:00:00.000Z");

describe("buildForwardHeaders", () => {
  it("always carries webhook-id (the delivery id) and webhook-timestamp (unix seconds of this attempt)", () => {
    const h = buildForwardHeaders({ deliveryId: "d_1", originalHeaders: {}, body: "{}", now: NOW });
    expect(h["webhook-id"]).toBe("d_1");
    expect(h["webhook-timestamp"]).toBe(String(Date.parse("2026-12-23T10:00:00Z") / 1000));
    expect(h["webhook-signature"]).toBeUndefined();
  });

  it("matches the published Standard Webhooks / Svix signature example", () => {
    // Example from the Standard Webhooks spec / Svix docs: an independent
    // source of truth, not a recomputation of our own HMAC.
    const h = buildForwardHeaders({
      deliveryId: "msg_p5jXN8AQM9LWM0D4loKWxJek",
      originalHeaders: {},
      body: '{"test": 2432232314}',
      secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
      now: new Date(1614265330 * 1000),
    });
    expect(h["webhook-signature"]).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("forwards provider routing headers but strips signatures, credentials, hop-by-hop and length", () => {
    const h = buildForwardHeaders({
      deliveryId: "d_1",
      body: "{}",
      now: NOW,
      originalHeaders: {
        "x-github-event": "push",
        "x-github-delivery": "guid-1",
        "x-shopify-topic": "orders/create",
        "content-type": "application/json; charset=utf-8",
        "stripe-signature": "t=1,v1=abc",
        "x-hub-signature-256": "sha256=abc",
        "x-hub-signature": "sha1=abc",
        "x-shopify-hmac-sha256": "abc",
        "x-webhook-signature": "abc",
        authorization: "Bearer ingest-secret",
        cookie: "s=1",
        host: "inspector.local",
        "content-length": "2",
        connection: "keep-alive",
        "transfer-encoding": "chunked",
      },
    });
    expect(h).toMatchObject({
      "x-github-event": "push",
      "x-github-delivery": "guid-1",
      "x-shopify-topic": "orders/create",
      "content-type": "application/json; charset=utf-8",
    });
    for (const gone of [
      "stripe-signature", "x-hub-signature-256", "x-hub-signature", "x-shopify-hmac-sha256",
      "x-webhook-signature", "authorization", "cookie", "host", "content-length", "connection",
      "transfer-encoding",
    ]) {
      expect(h).not.toHaveProperty(gone);
    }
  });

  it("replaces an upstream sender's Standard Webhooks headers with our own", () => {
    const h = buildForwardHeaders({
      deliveryId: "d_ours",
      body: "{}",
      now: NOW,
      originalHeaders: { "webhook-id": "msg_theirs", "webhook-timestamp": "1", "webhook-signature": "v1,theirs" },
    });
    expect(h["webhook-id"]).toBe("d_ours");
    expect(h["webhook-timestamp"]).not.toBe("1");
    expect(h).not.toHaveProperty("webhook-signature");
  });

  it("defaults content-type to JSON when the provider sent none", () => {
    const h = buildForwardHeaders({ deliveryId: "d_1", originalHeaders: {}, body: "{}", now: NOW });
    expect(h["content-type"]).toBe("application/json");
  });

  it("adds ordering headers and the superseded flag when given", () => {
    const h = buildForwardHeaders({
      deliveryId: "d_1", originalHeaders: {}, body: "{}", now: NOW,
      ordering: { key: "sub_123", occurred_at: new Date("2026-12-23T09:59:58.123Z"), occurred_at_source: "provider" },
      superseded: true,
    });
    expect(h).toMatchObject({
      "x-inspector-ordering-key": "sub_123",
      "x-inspector-occurred-at": "2026-12-23T09:59:58.123Z",
      "x-inspector-occurred-at-source": "provider",
      "x-inspector-superseded": "true",
    });
  });

  it("never passes through x-inspector-* headers a sender supplied", () => {
    const h = buildForwardHeaders({
      deliveryId: "d_1", body: "{}", now: NOW,
      originalHeaders: { "x-inspector-superseded": "false", "x-inspector-ordering-key": "spoofed" },
    });
    expect(h).not.toHaveProperty("x-inspector-superseded");
    expect(h).not.toHaveProperty("x-inspector-ordering-key");
  });
});
