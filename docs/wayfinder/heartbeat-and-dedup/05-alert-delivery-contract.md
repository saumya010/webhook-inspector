---
title: What does the outgoing alert look like and how is it delivered?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: [04]
---

## Question

The generic outbound alert webhook: JSON payload (fired/resolved events, endpoint, last_seen, threshold, window), whether it is HMAC-signed by us, global vs per-endpoint target URL, and what happens when the alert target itself is down (retry? reuse the delivery pipeline? log-and-drop?).

## Resolution (2026-12-23, grilled with user)

- **Target:** global `GAP_ALERT_URL`, overridable per endpoint via `activity_schedule.alert_url`. Neither set → Gap Alerts still recorded, nothing sent, warning logged.
- **Payload** (POST JSON):
  `type` (`gap_alert.fired` | `gap_alert.resolved`), `id` (gap_alert _id), `occurred_at`, `endpoint {id, slug, name}`, `last_seen_at` (nullable), `threshold_period` (`active` | `off_hours`), `silence_threshold_min`, `fired_at`, `resolved_at` (nullable), `gap_duration_s` (nullable), `text` (one-line human summary, so a Slack incoming webhook renders it unchanged).
- **Signing:** Standard Webhooks headers (`webhook-id` = notification id, stable across resends; `webhook-timestamp`; `webhook-signature`) when `GAP_ALERT_SIGNING_SECRET` is set; unsigned otherwise.
- **Delivery = outbox on the Gap Alert doc**, not BullMQ (alerts must survive the pipeline being what's broken): `fired_notification` / `resolved_notification` = `{sent_at, attempts, last_error, abandoned_at}`. Each 60s tick retries unsent ones, 10s timeout, abandon after 24h.
- **Outcome classification:** reuse `classifyAttempt` (`src/delivery/retry.ts`): 2xx sent; retryable (5xx/408/429/timeout/network) retried next tick; permanent 4xx abandoned immediately, logged + metric.
- **Ordering:** Resolved is sent only after Fired is sent or abandoned.
- **At-least-once:** crash between POST and `sent_at`, or brief leader overlap, may resend; same `webhook-id` lets receivers dedupe. No send lease.
- **Tick shape:** evaluate state first (Mongo only), then send with concurrency ≤ 5; skip a tick if the previous one is still running.
