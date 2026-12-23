---
title: What do existing endpoints and deliveries look like after the schema changes land?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

Existing `endpoints` docs have no `activity_schedule`, `event_id_source`, `ordering` or `destinations[].signing_secret_ref`; existing deliveries have no `idempotency_source` or `ordering`. Confirm "absent = today's behaviour" for each (or choose defaults), what API/MCP responses show for absent fields, and whether any changed default (e.g. generic endpoints now preferring the `webhook-id` header) needs an explicit opt-in for endpoints created before the change.

## Resolution (2026-12-23, grilled with user)

- **Absent = today's behaviour:** no `activity_schedule` → not monitored; no `ordering` → no ordering headers; no `signing_secret_ref` → unsigned forwards; old deliveries keep no `idempotency_source`/`ordering` (no backfill; superseded check ignores them).
- **Two changes apply to all endpoints, no opt-in** (documented in README): generic endpoints prefer `webhook-id` and drop the timestamp from the fallback hash (keeping the old behaviour keeps the retry-dedup bug); every forward carries `webhook-id`, `webhook-timestamp` and original provider headers minus signatures.
- **`effective` block** in endpoint API/MCP responses shows resolved `event_id_source` (+ `event_id_source_is_default`) and `ordering` presets; stored fields returned as-is, absent omitted.
- **Validation** at POST/PATCH (trust boundary), `400 {error, field}`: IANA timezone accepted by `Intl.DateTimeFormat`; `HH:MM` 00:00–23:59; days from the fixed set; thresholds integer ≥ 5; `muted_until` in the future; alert URL http(s); `from` enums; path/name strings ≤ 256 chars, no leading `$` in paths. PATCH replaces `activity_schedule` / `event_id_source` / `ordering` whole; `since` is server-set on any `activity_schedule` write.
- **Editing a schedule mid-alert** keeps the open Gap Alert (resolves on next delivery) and resets `since`; removing the schedule closes it silently.
