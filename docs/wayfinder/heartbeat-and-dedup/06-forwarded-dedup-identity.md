---
title: What dedup identity does the service forward to the receiving app?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: [01]
---

## Question

`src/worker.ts` forwards only `Content-Type`, so redeliveries (stale sweep, replay, timeout-after-success) reach the app with nothing to dedupe on. Which header(s) to send (name per convention from ticket 01), carrying which value (idempotency_key, delivery_id, provider event id), stable across retries and replays — and should original provider headers/signature be forwarded too?

## Resolution (2026-12-23, grilled with user)

- **Headers:** every forward carries Standard Webhooks `webhook-id`, `webhook-timestamp` (time of this attempt) and, when the destination has a secret, `webhook-signature` (spec: HMAC over `id.timestamp.body`). New optional `destinations[].signing_secret_ref`, resolved like `verification.secret_ref`. No `Idempotency-Key` (IETF draft, client→API).
- **`webhook-id` value:** the delivery `_id` — stable across retries, stale-claim recovery, single and bulk replay. Not the internal `idempotency_key` (format changing; not header-safe).
- **Original headers:** forwarded, minus hop-by-hop, `host`, `content-length`, and provider signature headers (`stripe-signature`, `x-hub-signature-256`, `x-shopify-hmac-sha256`, the generic scheme's signature header) — their timestamps go stale on our retries and our `webhook-signature` replaces them. Routing headers (`X-GitHub-Event`, `X-Shopify-Topic`, `X-GitHub-Delivery`) survive.
- **Replay keeps the same id**, including replay of an already-delivered delivery: the inspector never bypasses receiver-side dedup; deliberate reprocessing is the receiver's call.
