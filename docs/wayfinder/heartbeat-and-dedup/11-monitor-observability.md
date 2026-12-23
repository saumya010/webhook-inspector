---
title: How is the gap monitor itself observed, and who watches the watcher?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

What the service exposes about the gap monitor: Prometheus metrics (open Gap Alerts, notification failures/abandons, check duration, last successful check), whether API/MCP get a "Last Seen per endpoint" view, and how a dead or stuck worker (no leader running checks) is detected — since then no Gap Alert can ever fire.

## Resolution (2026-12-23, grilled with user)

- **Metrics** (worker, already scraped at `worker:3001`): `webhook_gap_checks_total{result}`, `webhook_gap_check_duration_seconds`, `webhook_gap_check_last_success_timestamp_seconds`, `webhook_gap_alerts_open{endpoint}` (0/1, set each check), `webhook_gap_alert_notifications_total{type, outcome="sent"|"retry"|"abandoned"}`.
- **State view:** `GET /api/monitor/endpoints` + read-only MCP tool `list_endpoint_activity`: per monitored endpoint `last_seen_at`, `threshold_period`, `silence_threshold_min`, `silence_s`, `muted_until`, open Gap Alert; plus a `monitor` block (`last_success_at`, `leader_instance`). Silence computed on read by the **same function** the check uses — view and alerts can't disagree.
- **Watching the watcher:** optional `GAP_MONITOR_HEARTBEAT_URL`; the leader GETs it after each successful check (≤ 1/min). An external service (healthchecks.io, Uptime Kuma, a cron elsewhere) alerts when pings stop — the only option that survives the whole stack being down. Rejected: Prometheus rule (no Alertmanager, dies with the stack); stale monitor on `/readyz` (would pull a healthy API out of rotation).
- **Tracing:** `gap_monitor.check` span per tick, child `gap_alert.notify` per send via `withSpan`; the trace id is stored on the Gap Alert doc (like `deliveries.trace_id`).
