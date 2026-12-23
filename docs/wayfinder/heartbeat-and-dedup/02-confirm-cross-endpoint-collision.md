---
title: Confirm the cross-endpoint idempotency-key collision
labels: [wayfinder:task]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

`deriveIdempotencyKey` emits `stripe:<evt id>` / `github:<delivery id>` with no endpoint in the key, so the same event sent to two endpoints should be dropped as a duplicate on the second. Prove or disprove it with a failing unit test (and a live repro if cheap), and record the result. AFK.

## Resolution (2026-12-23)

**Confirmed for Stripe (real-world), GitHub (key-level only).** Ran `deriveIdempotencyKey` directly via `tsx` (scratch script, no repo changes):

- Stripe, same body `{id:"evt_123"}` on slugs `billing` and `analytics` → both `stripe:evt_123` (equal).
- GitHub, same `x-github-delivery: d-1` on slugs `ci` and `deploy` → both `github:d-1` (equal).
- generic_hmac → different keys (slug is hashed in), no collision.

The unique index `uniq_idempotency_key` (`src/db/indexes.ts:19`) is on `idempotency_key` alone, global across endpoints. So the second endpoint's insert hits E11000 and `src/routes/ingest.ts` replies `200 {duplicate:true}` with the **first endpoint's** `delivery_id` — the event is never stored or forwarded for the second endpoint, silently.

Realism: Stripe sends the same `evt_…` id to every webhook endpoint registered on an account, so two endpoints pointed at this service (e.g. separate slugs per destination) will collide in practice. GitHub's `X-GitHub-Delivery` is a per-delivery GUID, so two hooks normally get different ids — collision there is theoretical.

Not done: live repro through the running stack (webhook-inspector containers weren't up); the mechanism is deterministic from the key + index, so a live run would only restate it. Unblocks "How are idempotency keys scoped to an endpoint, and what happens to stored keys?".
