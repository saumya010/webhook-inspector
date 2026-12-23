---
title: How are idempotency keys scoped to an endpoint, and what happens to stored keys?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: [02]
---

## Question

If ticket 02 confirms the collision: new key format (e.g. `<endpoint_id>:stripe:<id>`) vs. a compound unique index `{endpoint_id, idempotency_key}`, and what happens to existing documents (migration, dual-read, or let the 30-day TTL age them out). Evidence E8 (unique index can't build on dirty data) applies.

## Resolution (2026-12-23, grilled with user)

- **Scoping:** replace the global unique index `uniq_idempotency_key` with a compound unique index `{endpoint_id: 1, idempotency_key: 1}`. The duplicate lookup in `src/routes/ingest.ts:179` must also filter by `endpoint_id` (today it returns another endpoint's delivery on collision). Builds safely: existing data is already globally unique, so no E8-style failure.
- **Key formats** (from "How does a generic endpoint declare where its event ID lives?"):
  - Event ID: `<scheme>:<value>` — identical to today's stored `stripe:evt_…` / `github:<guid>`, so no straddle at deploy.
  - Body-hash fallback: `<scheme>:body:<sha256(slug+body)>`.
  - `from:"none"`: `<scheme>:none:<new ObjectId>`.
  - Old timestamp-based generic keys simply stop matching (accepted with the timestamp drop).
- **Rollout:** no backfill. `ensureIndexes` creates the compound index first, then drops `uniq_idempotency_key` if present — never a window without uniqueness. Existing docs age out via the 30-day TTL. Rolling-deploy old instances only keep their pre-existing bug.
