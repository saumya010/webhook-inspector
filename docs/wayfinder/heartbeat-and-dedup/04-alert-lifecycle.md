---
title: When does a gap alert fire, repeat, and resolve?
labels: [wayfinder:grilling]
status: closed
assignee: claude
parent: map
blocked_by: [03]
---

## Question

The alert state machine that prevents alert fatigue: what counts as a gap at the moment a window opens (e.g. start of active hours after a quiet night), how often the check runs, whether a firing alert repeats or stays silent until resolved, what "resolved" means (first event back?), where alert state is stored so a leader handover doesn't re-fire, and whether snooze/mute exists.

Carried over from the schedule ticket: (1) a window opens after a quiet off-period — Mon 09:00 with Last Seen Fri 17:55 and a 30-min active threshold: fire immediately, or start counting at window open? (2) an endpoint with no deliveries yet (Last Seen null): count from schedule creation, or never alert until first delivery?

## Resolution (2026-12-23, grilled with user)

- **Check cadence:** every 60s, leader-gated (`tryBecomeLeader`), alongside the existing sweep/scanner in `src/worker.ts`. Detection lag ≤ threshold + ~60s.
- **Silence clock:** silence = now − max(Last Seen, start of the current threshold period, `activity_schedule.since`, mute end). A Gap exists when silence > the Silence Threshold applying now. Consequences: no Monday-morning false alarm (clock restarts at window open); a never-wired endpoint alerts, counted from when the schedule was set; a mute ending gives the provider one threshold to resume.
- **Fire once:** one Fired notification per Gap, no reminders.
- **Resolve:** first stored delivery with `received_at` > `fired_at` resolves it on the next check; Resolved notification carries the gap duration. Leaving an Active Window does not resolve. Removing the schedule closes the alert silently.
- **State** (ADR: `docs/adr/0001-one-open-gap-alert-via-partial-unique-index.md`): new `gap_alerts` collection, one doc per Gap Alert (`endpoint_id`, `state: firing|resolved|closed`, `fired_at`, `resolved_at`, `last_seen_at_fire`, threshold applied). Partial unique index on `{endpoint_id}` where `state: "firing"` → at most one open alert per endpoint; firing = insert, E11000 = already firing, skip. Same DB-enforced pattern as idempotency (E3). Leader handover can't double-fire.
- **Mute:** optional `activity_schedule.muted_until`; while muted, neither fire nor resolve. No automatic flap suppression — tuning the threshold is the lever.
- New schedule field: `activity_schedule.since` (when the schedule was set/changed).
