---
title: What does an endpoint's expected-activity schedule look like?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: []
---

## Question

Shape of the per-endpoint monitor config on `endpoints`: how active hours are expressed (days of week, start/end, IANA timezone, multiple windows?), max-silence values for active vs off-hours (or "don't monitor off-hours"), whether monitoring is opt-in, defaults, and how it is set (existing endpoints API, MCP).

## Resolution (2026-12-23, grilled with user)

Terms in `GLOSSARY.md` (Activity Schedule, Active Window, Silence Threshold, Last Seen, Gap).

- **Opt-in.** Only endpoints with an `activity_schedule` are monitored.
- **Shape** (optional field on `EndpointDoc`):
  ```ts
  activity_schedule?: {
    timezone: string;                 // IANA, e.g. "Asia/Kolkata"
    windows: Array<{ days: ("mon"|"tue"|"wed"|"thu"|"fri"|"sat"|"sun")[]; start: "HH:MM"; end: "HH:MM" }>;
    active_threshold_min: number;     // >= 5
    off_hours_threshold_min: number | null; // null = not monitored outside windows; >= 5 otherwise
  }
  ```
- Windows are local wall-clock (DST-stable); `end < start` crosses midnight; several windows allowed; overlaps union (inside if any matches); empty `windows` = always active.
- Thresholds are whole minutes, each independently >= 5; no ordering rule between them.
- **Last Seen** = `received_at` of the endpoint's newest stored delivery (`by_endpoint_recent` index). Failed-signature 401s and duplicates don't count — so a rotated provider secret surfaces as a Gap.
- Set via existing `POST`/`PATCH` endpoint routes; MCP read-only.

Deferred to "When does a gap alert fire, repeat, and resolve?": window-opening after a quiet off-period (Mon 09:00, Last Seen Fri 17:55), and endpoints with no deliveries yet (Last Seen null).
