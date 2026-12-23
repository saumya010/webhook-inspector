---
title: What ordering guarantee does the service promise, and keyed on what?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: [01]
---

## Question

State the contract before the mechanism: ordered per endpoint, per provider object (e.g. Stripe `data.object.id`), or "newest wins" signalled to the app? Ordered by received_at or a provider timestamp/sequence? What happens to later events when an earlier one is retrying or dead — wait, skip, or deliver and flag?

## Resolution (2026-12-23, grilled with user)

- **Contract: ordering metadata, never reordering** (ADR: `docs/adr/0002-ordering-metadata-not-reordering.md`). No provider delivers in order (research ticket), so FIFO by `received_at` preserves disorder, and true reordering needs a hold-back window plus head-of-line blocking (dead events block or break the guarantee). Instead the service extracts and forwards an Ordering Key and Occurred-At; the receiving app applies **newest-wins** per key. Nothing blocks; per-endpoint cap, retries, dead, replay are unaffected.
- **Config:** optional `ordering` on `EndpointDoc`: `{ key: {from: "header"|"body", name_or_path}, occurred_at: {from, name_or_path} }`. Presets: Stripe key `data.object.id`; Shopify-style key body `id`, occurred-at `X-Shopify-Triggered-At`; GitHub none. Unset → no ordering headers.
- **Missing occurred-at:** fall back to `received_at`, marked by source. Spec notes Stripe's guidance: treat the event as "something changed" and re-fetch the object.
- **Forwarded headers** (omitted when no `ordering` config): `x-inspector-ordering-key`, `x-inspector-occurred-at` (RFC 3339), `x-inspector-occurred-at-source: provider|received`. Not `webhook-*` (reserved by Standard Webhooks).
- **Stored** on the delivery: `ordering: {key, occurred_at, occurred_at_source}`, partial index `{endpoint_id, "ordering.key", "ordering.occurred_at"}` → "history of object X in true order" is one query (API/MCP).
- **Superseded flag:** on each forward attempt, if a newer delivered event exists for the same key, add `x-inspector-superseded: true`. Flag only, never drop.
