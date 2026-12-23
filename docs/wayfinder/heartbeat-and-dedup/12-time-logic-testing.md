---
title: How are the time-based rules tested and verified live?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

Test strategy for the silence clock and Active Windows (injectable clock vs fake timers, DST spring-forward/fall-back, cross-midnight windows, mute end, schedule set with no deliveries), plus which live experiments produce EVIDENCE.md rows per Verification.md's standard (e.g. real Fired/Resolved against a receiver, leader handover not double-firing, cross-endpoint Stripe event now stored twice).

## Resolution (2026-12-23, grilled with user)

- **Clock injection:** all gap logic in a pure `evaluateSilence({now, lastSeenAt, schedule, mutedUntil, openAlert}) → {period, threshold, silenceS, isGap}`; `now` passed explicitly (same pattern as `computeBackoffMs`'s `randomFn`). The 60s loop is a thin Mongo read → evaluate → write shell. No fake timers. Same function serves `GET /api/monitor/endpoints`.
- **Timezones:** built-in `Intl.DateTimeFormat` with `timeZone` via a small local-weekday/time helper; no new dependency. Wall-clock window matching makes DST need no special arithmetic.
- **Unit tests** (one table-driven file): inside/outside windows with and without off-hours threshold; cross-midnight window (23:30, 05:59); overlap union and empty-windows-always-active; Monday window-open clock restart (no alert 09:00, alert 09:31); null Last Seen counts from `schedule.since`; mute-end restart; `America/New_York` spring-forward and fall-back with a window edge in each; `Asia/Kolkata` half-hour offset.
- **Live evidence rows** (no Testcontainers; project convention): (a) gap fires + resolves exactly once against a real receiver; (b) two workers, leader killed around fire time → still one Fired, partial unique index E11000 seen; (c) alert target down then up → retries, Fired before Resolved; (d) worker killed → Monitor Heartbeat pings stop at the external watcher; (e) one Stripe event to two endpoints → stored twice after compound index; (f) re-signed generic retry, same `webhook-id` → deduped; (g) same `webhook-id` across retry and replay, replayed old event carries `x-inspector-superseded: true`; (h) create-compound-then-drop-old index migration on existing data, no error.
- **Time scale:** live runs use the real 5-min minimum threshold and real 60s check interval, no test-only overrides (E11 precedent); ~6–7 min per gap experiment.
- Noted (outside this map): EVIDENCE.md row E13 is stale — `Retry-After` was fixed 2026-10-28; update when new rows are added.
