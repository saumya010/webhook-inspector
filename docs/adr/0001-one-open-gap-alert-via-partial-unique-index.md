---
status: accepted
---

# One open Gap Alert per endpoint, enforced by a partial unique index

The gap check runs on whichever worker holds the leader lock, and leadership can change between ticks (or briefly overlap when a lock expires mid-check), so two processes can decide at the same moment that an endpoint's Gap should fire. We store Gap Alerts in their own `gap_alerts` collection with a partial unique index on `{endpoint_id}` where `state: "firing"`: firing is a plain insert, and a duplicate-key error means "already firing — skip". The database, not application logic, guarantees at most one open alert and therefore at most one Fired notification per Gap — the same reasoning as the idempotency unique index (EVIDENCE.md E3, where an application-level check-then-insert let 500 concurrent duplicates through).

## Considered Options

- **Alert state as a field on the endpoint document, updated with a conditional `findOneAndUpdate`.** Also race-safe, but keeps only the current alert (no history of past Gaps), and correctness depends on every writer getting the filter right rather than on a schema-level constraint.
- **Check-then-insert in application code** (look for an open alert, insert if none). Rejected: this is exactly the race E3 measured.

## Consequences

- Resolving or closing an alert must flip `state` away from `"firing"` before a new Gap on the same endpoint can fire; a stuck `firing` row blocks future alerts for that endpoint.
- Like E8, the index can't be built if duplicate open alerts already exist — create it before the check ever runs.
