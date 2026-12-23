---
title: Should dedup also catch distinct events that describe the same change?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

Stripe documents occasionally sending two event objects with different `id`s for one change (research ticket 01). Delivery-level dedup on `idempotency_key` can't catch these. Should the service add a second, optional semantic key (e.g. `data.object.id`+`type`, per provider preset) — and if so, does a semantic duplicate get dropped, or forwarded flagged so the receiving app decides?

## Resolution (2026-12-23, grilled with user) — ruled out of scope

The service adds nothing for semantic duplicates. Reasons: (1) for state-updating handlers, the ordering metadata from "What ordering guarantee does the service promise, and keyed on what?" already makes a second same-change event a newest-wins no-op; (2) a semantic key like `data.object.id + type` is wrong for repeatable types (`invoice.updated` fires many times per invoice), so service-side marking or dropping either misses cases or drops real changes; (3) for action-style handlers ("send receipt on `invoice.paid`"), the only correct dedup point is the receiver, keyed on its own business action ("receipt already sent for `in_123`"). The spec should document this case and that receiver pattern alongside newest-wins.
