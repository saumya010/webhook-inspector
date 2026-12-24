---
title: How do providers identify events, sign retries, and signal order?
labels: [wayfinder:research]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

For Stripe, GitHub, Shopify, Standard Webhooks/Svix and one generic-HMAC provider: where is the stable event ID (header vs body path)? Does a retry keep the same ID and the same signature timestamp, or re-sign with a fresh one? What does the provider promise (or not) about ordering, and what field could order events (created timestamp, sequence, object version)? Separately: what outbound conventions exist for passing a dedup identity downstream (Standard Webhooks `webhook-id`, IETF `Idempotency-Key` draft, others)?

## Resolution (2026-12-23)

Findings: [research/01-provider-event-identity.md](research/01-provider-event-identity.md) (originally on the throwaway branch `research/provider-event-identity`, commit c1e1a5d).

- Stable IDs: Stripe `body.id`, GitHub `X-GitHub-Delivery`, Shopify `X-Shopify-Webhook-Id`, Standard Webhooks `webhook-id`, Slack `event_id` (Slack retry behaviour unconfirmed).
- Stripe and Standard Webhooks re-sign every retry with a fresh timestamp → our generic key (which hashes `x-webhook-timestamp`) makes each retry look new. Timestamp is per attempt, not per event.
- Stripe can emit two distinct events (different ids) for one change; dedup on `data.object.id`+`type` catches those.
- GitHub has no automatic retries → an outage loses events for good; the gap monitor matters most there.
- No provider guarantees order. Ordering must use a provider "occurred at" field (Shopify `X-Shopify-Triggered-At`/`updated_at`, GitHub payload timestamps) or re-fetch; Stripe explicitly says don't order by `created`.
- Downstream convention: Standard Webhooks `webhook-id`; IETF `Idempotency-Key` is still a draft (-09, Nov 2026) aimed at client→API.
