---
status: accepted
---

# Forward ordering metadata; never reorder deliveries

Out-of-order events are in scope, but the service does not deliver them in order. It extracts a per-endpoint Ordering Key and Occurred-At, forwards them as `x-inspector-*` headers (flagging Superseded deliveries), and the receiving app applies newest-wins per key. None of the providers we support (Stripe, GitHub, Shopify, Standard Webhooks/Svix, Slack) promises delivery order, so FIFO by `received_at` would faithfully preserve the provider's disorder; real reordering requires holding every event back for a window to wait for late earlier ones, and then serialising per key.

## Considered Options

- **Strict ordered delivery per key with a hold-back window.** Rejected: adds the window's latency to every event; one retrying event blocks everything behind it for that key (head-of-line blocking); a dead event forces a choice between blocking forever and skipping (which breaks the guarantee); and it conflicts with the existing per-endpoint concurrency cap, retry scanner, and bulk replay.
- **Metadata by default, strict ordering opt-in per endpoint.** Rejected for now: doubles the scope for a mode whose guarantee still fails on dead events.

## Consequences

- Correctness under reordering is the receiver's job (newest-wins, or re-fetch the object — Stripe's own guidance); the spec and README must say so plainly so nobody assumes FIFO.
- Where a provider gives no trustworthy occurred-at, the header falls back to `received_at` and says so (`x-inspector-occurred-at-source: received`).
