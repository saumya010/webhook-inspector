---
title: Silent-gap monitor + hardened idempotent receiver
labels: [wayfinder:map]
status: closed
---

> **Destination reached 2026-12-23.** Every ticket is closed and nothing remains in Not yet specified. The decisions below (plus `GLOSSARY.md`, ADRs 0001–0002) are the build-ready spec, consolidated in [SPEC.md](SPEC.md) with an implementation order.

## Destination

A build-ready spec, for this repo, covering (1) a per-endpoint "webhooks went silent" monitor that alerts a generic outbound webhook, and (2) the remaining idempotent-receiver gaps: dedup identity forwarded to the receiving app, configurable event-ID source, endpoint-scoped keys, and an ordering guarantee. Done when nothing is left to decide before implementation.

## Notes

- Domain: webhook-inspector (TS, Fastify, MongoDB, BullMQ, Redis). Read `.claude/PRD.md`, `.claude/Verification.md`, `.claude/MEMORY.md` first (project CLAUDE.md requires it); record decisions in `.claude/MEMORY.md` too.
- Learning project: explain the *why* of each decision; HITL tickets are answered by the user, not the agent.
- Already present (don't re-decide): ingest persists → enqueues → 202 (`src/routes/ingest.ts`); unique-index dedup on `idempotency_key` (`src/db/indexes.ts`, evidence E3/E8); atomic claim + stale sweep; leader-gated `setInterval` jobs (`src/delivery/leader-lock.ts`, `src/worker.ts`); `by_endpoint_recent` index makes "latest per endpoint" an index seek.
- Charting decisions (2026-12-23): alert target = generic outbound webhook (POST JSON to a URL); gap check runs in the worker, leader-gated, reading Mongo; thresholds = fixed per endpoint (active hours + tz, max silence active / off-hours); event ordering is in scope.
- Tracker: local markdown (no `gh` on this machine). Tickets are sibling files; `blocked_by` in frontmatter; claim = set `assignee`.

## Decisions so far

- [How do providers identify events, sign retries, and signal order?](01-provider-event-identity.md): every provider has a stable per-event ID that survives retries, but Stripe/Standard Webhooks re-sign retries with fresh timestamps (so our generic key fails); no provider guarantees order; `webhook-id` is the downstream convention.
- [Confirm the cross-endpoint idempotency-key collision](02-confirm-cross-endpoint-collision.md): confirmed — Stripe/GitHub keys aren't endpoint-scoped and the unique index is global, so the same Stripe event to a second endpoint is silently dropped as a duplicate.
- [What does an endpoint's expected-activity schedule look like?](03-endpoint-schedule-shape.md): opt-in `activity_schedule` on the endpoint — IANA tz, weekly local Active Windows (cross-midnight, unioned, empty = always), active + optional off-hours Silence Threshold in minutes (>=5); Last Seen = newest stored delivery.
- [When does a gap alert fire, repeat, and resolve?](04-alert-lifecycle.md): 60s leader-gated check; silence counted from max(Last Seen, threshold-period start, schedule set, mute end); one Fired + one Resolved per Gap; state in `gap_alerts` with a partial unique index so only one alert can be open per endpoint.
- [What does the outgoing alert look like and how is it delivered?](05-alert-delivery-contract.md): generic JSON (+Slack-ready `text`), Standard Webhooks signing, global URL with per-endpoint override; outbox on the Gap Alert retried each tick (not BullMQ), `classifyAttempt` reused, at-least-once with stable `webhook-id`.
- [What dedup identity does the service forward to the receiving app?](06-forwarded-dedup-identity.md): Standard Webhooks headers on every forward, `webhook-id` = delivery `_id` (stable across retries and replays, even of delivered), optional per-destination signing; original headers forwarded minus provider signatures.
- [How does a generic endpoint declare where its event ID lives?](07-configurable-event-id-source.md): `event_id_source` (header / body path / none) with per-scheme defaults; missing → `sha256(slug+body)` fallback (timestamp dropped), recorded as `idempotency_source`; `none` is the escape hatch for ID-less identical payloads.
- [How are idempotency keys scoped to an endpoint, and what happens to stored keys?](08-endpoint-scoped-keys.md): compound unique index `{endpoint_id, idempotency_key}` replaces the global one (create-then-drop on startup, no backfill); Event ID keys keep today's `<scheme>:<value>` format, fallback `<scheme>:body:<hash>`, `<scheme>:none:<oid>`.
- [What ordering guarantee does the service promise, and keyed on what?](09-ordering-guarantee.md): no reordering — forward Ordering Key + Occurred-At (`x-inspector-*` headers, per-endpoint `ordering` config with presets, `received_at` fallback marked) for receiver-side newest-wins; stored + indexed; superseded deliveries flagged, never dropped.
- [How is the gap monitor itself observed, and who watches the watcher?](11-monitor-observability.md): five `webhook_gap_*` metrics, `GET /api/monitor/endpoints` + MCP `list_endpoint_activity` sharing the check's silence function, external Monitor Heartbeat URL as the watcher of the watcher, traces linked from Gap Alerts.
- [How are the time-based rules tested and verified live?](12-time-logic-testing.md): pure `evaluateSilence` with injected `now`, `Intl` for timezones (no dependency), 8 table-driven unit groups incl. DST and half-hour offsets; live EVIDENCE rows a–h at real intervals, no test overrides.
- [What do existing endpoints and deliveries look like after the schema changes land?](13-existing-endpoint-rollout.md): absent fields = today's behaviour, no backfill; `webhook-id` preference and new forward headers apply to all; computed `effective` block in responses; strict 400 validation on the new fields; schedule edits keep an open alert.

## Not yet specified

_None — remaining fog graduated into tickets on 2026-12-23._

## Out of scope

- Learned/statistical baselines for "expected window" — fixed per-endpoint thresholds chosen instead.
- Provider-specific chat formatting (Slack blocks, Discord embeds) — generic webhook only; n8n/Slack can adapt it.
- Kafka or other log-based brokers (PRD non-goal).
- [Should dedup also catch distinct events that describe the same change?](10-semantic-duplicates.md): no service-side semantic dedup — a heuristic key drops real repeatable changes; receivers dedupe on their own business action, ordering metadata covers state updates.
