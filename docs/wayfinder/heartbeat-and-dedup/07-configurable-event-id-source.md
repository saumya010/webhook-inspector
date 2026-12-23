---
title: How does a generic endpoint declare where its event ID lives?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: [01]
---

## Question

The generic key hashes slug+body+`x-webhook-timestamp`, so a provider that re-signs retries with a fresh timestamp defeats dedup. How does an endpoint declare its event-ID source (header name, JSON path, preset per provider), what is the fallback when it's absent, and should the timestamp drop out of the hash?

## Resolution (2026-12-23, grilled with user)

- **Config:** optional `event_id_source` on `EndpointDoc`, any scheme, set via existing POST/PATCH:
  `{from:"header", name}` | `{from:"body", path}` (dot path) | `{from:"none"}`.
  Defaults when unset: stripe → body `id`; github → header `x-github-delivery`; generic_hmac → header `webhook-id` if present.
- **Missing ID → fall back** to `sha256(slug + body)` and record `idempotency_source: "event_id" | "body_hash" | "none"` on the delivery (queryable misconfiguration signal).
- **Timestamp dropped** from the fallback hash (it is per-attempt for Stripe-style/Standard Webhooks senders). Known cost: identical ID-less bodies collapse for the 30-day TTL — e.g. a periodic `{"status":"ok"}` would be stored once, then the gap monitor would alert. Escape hatch: `{from:"none"}` disables dedup for that endpoint (every request stored; key is unique per request).
- **Value normalization:** numbers stringified; empty/null/object/array = absent (→ fallback); > 256 chars hashed, not rejected.
- **Changing the source on a live endpoint** may let one straddling retry through as a new delivery; accepted and documented, no key versioning.
- Key format/scoping (endpoint prefix, index shape, migration) stays with "How are idempotency keys scoped to an endpoint, and what happens to stored keys?".
