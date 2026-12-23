# Spec: Silent-gap monitor + hardened idempotent receiver

Consolidated from the wayfinder map in this folder (`map.md`, tickets 01–13, all closed 2026-12-23). Each section links the ticket that holds the full reasoning. Vocabulary is defined in [`GLOSSARY.md`](../../../GLOSSARY.md); two decisions have ADRs in [`docs/adr/`](../../adr/).

**Out of scope:** learned/statistical thresholds; Slack/Discord-specific formatting; Kafka; service-side semantic dedup ([10](10-semantic-duplicates.md)).

---

## Part A — Idempotent receiver

### A1. Endpoint-scoped idempotency keys — [08](08-endpoint-scoped-keys.md), bug confirmed in [02](02-confirm-cross-endpoint-collision.md)

Today the same Stripe `evt_…` sent to two endpoints is silently dropped on the second (global unique index, unscoped key).

- Replace `uniq_idempotency_key` with a compound unique index `{endpoint_id: 1, idempotency_key: 1}`.
- `ensureIndexes`: create the compound index **first**, then drop `uniq_idempotency_key` if present. No backfill; old docs age out via the 30-day TTL.
- `src/routes/ingest.ts` duplicate lookup (E11000 branch) must filter by `endpoint_id` too.

### A2. Event ID source and key format — [07](07-configurable-event-id-source.md), facts from [01](01-provider-event-identity.md)

Optional `EndpointDoc.event_id_source`:

```ts
event_id_source?:
  | { from: "header"; name: string }
  | { from: "body"; path: string }   // dot path
  | { from: "none" };                // dedup disabled for this endpoint
```

| Scheme | Default when unset |
|---|---|
| stripe | body `id` |
| github | header `x-github-delivery` |
| generic_hmac | header `webhook-id`, if present |

Key formats (stored `idempotency_key`):

| Source | Key | `idempotency_source` |
|---|---|---|
| Event ID found | `<scheme>:<value>` (identical to today's Stripe/GitHub keys) | `event_id` |
| Event ID absent | `<scheme>:body:<sha256(slug + body)>` — **no timestamp** | `body_hash` |
| `from: "none"` | `<scheme>:none:<new ObjectId>` | `none` |

- Value normalization: numbers → string; empty/null/object/array = absent; > 256 chars → hashed.
- Known cost: identical ID-less bodies collapse for 30 days; `from: "none"` is the escape hatch.
- Changing `event_id_source` on a live endpoint may let one straddling retry through. Accepted; document.

### A3. What the receiving app gets — [06](06-forwarded-dedup-identity.md)

Every forward carries Standard Webhooks headers:

- `webhook-id` = delivery `_id`; **identical on every retry, stale-claim recovery, single and bulk replay — including replay of an already-delivered delivery**.
- `webhook-timestamp` = this attempt's time.
- `webhook-signature` = Standard Webhooks HMAC over `id.timestamp.body`, only when the destination has the new optional `destinations[].signing_secret_ref` (resolved like `verification.secret_ref`).
- Original provider headers forwarded, **minus** hop-by-hop, `host`, `content-length`, and provider signature headers (`stripe-signature`, `x-hub-signature-256`, `x-shopify-hmac-sha256`, `x-webhook-signature`).
- No `Idempotency-Key` header.

### A4. Ordering — [09](09-ordering-guarantee.md), [ADR 0002](../../adr/0002-ordering-metadata-not-reordering.md)

The service **never reorders**. It forwards metadata; the receiver applies newest-wins per Ordering Key.

```ts
ordering?: {
  key:         { from: "header" | "body"; name_or_path: string };
  occurred_at: { from: "header" | "body"; name_or_path: string };
}
```

- Presets: Stripe key `data.object.id`; Shopify-style key body `id`, occurred-at header `X-Shopify-Triggered-At`; GitHub none.
- Headers (omitted without `ordering`): `x-inspector-ordering-key`, `x-inspector-occurred-at` (RFC 3339), `x-inspector-occurred-at-source: provider | received` (falls back to `received_at`).
- Stored on the delivery: `ordering: {key, occurred_at, occurred_at_source}`; partial index `{endpoint_id, "ordering.key", "ordering.occurred_at"}`.
- On each forward attempt, if a newer **delivered** delivery exists for the same key: `x-inspector-superseded: true`. Flag only, never drop.
- Docs must state plainly: not FIFO; for Stripe, treat the event as "something changed" and re-fetch; for action-style handlers, dedupe on the business action ([10](10-semantic-duplicates.md)).

---

## Part B — Silent-gap monitor

### B1. Activity Schedule — [03](03-endpoint-schedule-shape.md)

Opt-in; endpoints without one are not monitored.

```ts
activity_schedule?: {
  timezone: string;                                   // IANA
  windows: { days: ("mon"|"tue"|"wed"|"thu"|"fri"|"sat"|"sun")[];
             start: "HH:MM"; end: "HH:MM" }[];        // end < start crosses midnight
  active_threshold_min: number;                       // >= 5
  off_hours_threshold_min: number | null;             // null = unmonitored off-hours
  alert_url?: string;                                 // overrides GAP_ALERT_URL (B4)
  muted_until?: Date;                                 // B2
  since: Date;                                        // server-set on every write
}
```

- Windows are local wall-clock (DST-stable), unioned when overlapping; empty `windows` = always active.
- **Last Seen** = `received_at` of the endpoint's newest stored delivery (`by_endpoint_recent`). 401s and duplicates don't count, so a rotated provider secret surfaces as a Gap.

### B2. Gap Alert lifecycle — [04](04-alert-lifecycle.md), [ADR 0001](../../adr/0001-one-open-gap-alert-via-partial-unique-index.md)

- Check every 60s, leader-gated (`tryBecomeLeader`), next to the sweep/scanner in `src/worker.ts`. Skip a tick if the previous is still running.
- **Silence** = `now − max(Last Seen, start of current threshold period, schedule.since, mute end)`. Gap when silence > the threshold applying now.
- One Fired and one Resolved notification per Gap, no reminders.
- Resolve: first stored delivery with `received_at > fired_at`. Leaving a window does not resolve. Removing the schedule closes silently. Editing the schedule keeps the alert open and resets `since`.
- While `muted_until` is in the future: neither fire nor resolve.
- New collection `gap_alerts`: `{endpoint_id, state: "firing"|"resolved"|"closed", fired_at, resolved_at, last_seen_at_fire, threshold_period, silence_threshold_min, trace_id, fired_notification, resolved_notification}`. Partial unique index `{endpoint_id}` where `state: "firing"`; fire = insert, E11000 = already firing → skip.

### B3. Alert payload — [05](05-alert-delivery-contract.md)

```json
{
  "type": "gap_alert.fired | gap_alert.resolved",
  "id": "<gap_alert _id>",
  "occurred_at": "...",
  "endpoint": { "id": "...", "slug": "...", "name": "..." },
  "last_seen_at": "... | null",
  "threshold_period": "active | off_hours",
  "silence_threshold_min": 30,
  "fired_at": "...",
  "resolved_at": "... | null",
  "gap_duration_s": 5400,
  "text": "⚠️ stripe-billing: no webhooks for 47 min (threshold 30, active hours)"
}
```

Signed with Standard Webhooks headers when `GAP_ALERT_SIGNING_SECRET` is set (`webhook-id` = notification id, stable across resends).

### B4. Alert delivery — [05](05-alert-delivery-contract.md)

- Target: `activity_schedule.alert_url` ?? `GAP_ALERT_URL`. Neither → alert recorded, nothing sent, warning logged.
- **Outbox on the Gap Alert doc, not BullMQ**: `fired_notification` / `resolved_notification` = `{sent_at, attempts, last_error, abandoned_at}`. Each tick: evaluate state first (Mongo only), then send pending notifications, concurrency ≤ 5, 10s timeout.
- Outcome via existing `classifyAttempt`: 2xx sent; retryable → next tick; permanent 4xx → abandon immediately; abandon all after 24h.
- Resolved is sent only after Fired is sent or abandoned. At-least-once; no send lease.

### B5. Observability — [11](11-monitor-observability.md)

- Metrics (worker): `webhook_gap_checks_total{result}`, `webhook_gap_check_duration_seconds`, `webhook_gap_check_last_success_timestamp_seconds`, `webhook_gap_alerts_open{endpoint}`, `webhook_gap_alert_notifications_total{type, outcome}`.
- `GET /api/monitor/endpoints` + read-only MCP tool `list_endpoint_activity`: per endpoint `last_seen_at`, `threshold_period`, `silence_threshold_min`, `silence_s`, `muted_until`, open Gap Alert; plus `monitor: {last_success_at, leader_instance}`. Computed with the same `evaluateSilence` as the check.
- **Monitor Heartbeat**: optional `GAP_MONITOR_HEARTBEAT_URL`, GET after each successful check (≤ 1/min), watched by an external service.
- Spans `gap_monitor.check` → `gap_alert.notify`; trace id stored on the Gap Alert.

---

## Part C — Rollout, API surface, validation — [13](13-existing-endpoint-rollout.md)

- Absent fields = today's behaviour; no backfill of endpoints or deliveries.
- Applies to all endpoints without opt-in (README must say so): generic `webhook-id` preference + timestamp-free fallback; new forward headers.
- Endpoint responses (API + MCP) add a computed `effective` block: resolved `event_id_source`, `event_id_source_is_default`, resolved `ordering`.
- POST/PATCH validation → `400 {error, field}`: timezone accepted by `Intl.DateTimeFormat`; `HH:MM` 00:00–23:59; days from the fixed set; thresholds integer ≥ 5; `muted_until` in the future; URLs http(s); `from` enums; path/name strings ≤ 256 chars, no leading `$`. PATCH replaces `activity_schedule` / `event_id_source` / `ordering` whole; clients can't set `since`.

---

## Part D — Testing and evidence — [12](12-time-logic-testing.md)

- Pure `evaluateSilence({now, lastSeenAt, schedule, mutedUntil, openAlert}) → {period, threshold, silenceS, isGap}`; `now` injected; timezones via `Intl.DateTimeFormat`, no new dependency.
- Unit tests (table-driven): in/out of window ± off-hours threshold; cross-midnight (23:30, 05:59); overlap union, empty windows; Monday restart (no alert 09:00, alert 09:31); null Last Seen from `since`; mute-end restart; `America/New_York` spring-forward + fall-back; `Asia/Kolkata`.
- Live EVIDENCE rows at real intervals (no test overrides): see the implementation order below for which slice produces which.
- Fix stale EVIDENCE row E13 (`Retry-After` is honored since 2026-10-28).

---

## Implementation order

Thin slices, each shippable and verifiable on its own. Receiver fixes first: they're smaller and fix live bugs.

| # | Slice | Spec | Proves |
|---|---|---|---|
| 1 | Compound unique index (create-then-drop) + endpoint filter on duplicate lookup | A1 | Evidence **e** (Stripe event to two endpoints stored twice), **h** (index migration on existing data) |
| 2 | `event_id_source` + defaults + new key formats + `idempotency_source` + validation + `effective` block | A2, C | Evidence **f** (re-signed generic retry deduped); unit tests for key derivation |
| 3 | Forward headers: `webhook-id` / `-timestamp`, header pass-through minus signatures, optional `signing_secret_ref` | A3 | Evidence **g** part 1 (same `webhook-id` across retry and replay) |
| 4 | `ordering` config + presets + stored field + partial index + `x-inspector-*` headers + superseded flag | A4 | Evidence **g** part 2 (replayed old event flagged superseded) |
| 5 | `evaluateSilence` + local-time helper + unit test table | B1, B2, D | Unit tests green |
| 6 | `activity_schedule` field + validation + `GET /api/monitor/endpoints` + MCP `list_endpoint_activity` | B1, B5, C | Manual: view matches expectation for a sample schedule |
| 7 | `gap_alerts` collection + partial unique index + 60s leader-gated check (fire/resolve/close, no sending yet) + metrics + spans | B2, B5 | Evidence **b** (leader killed around fire time → one alert) |
| 8 | Outbox notifications + payload + signing + `classifyAttempt` reuse | B3, B4 | Evidence **a** (fire + resolve once), **c** (target down then up, Fired before Resolved) |
| 9 | Monitor Heartbeat | B5 | Evidence **d** (worker killed → pings stop) |
| 10 | Docs: README (not FIFO, receiver patterns, behaviour changes), EVIDENCE rows a–h, fix E13, MEMORY | A4, C, D | — |
