# Webhook Delivery Inspector

A self-hostable service for receiving, verifying, and reliably delivering
webhooks — with full observability and an agent-facing debugging surface.

Point any provider at it. It verifies the signature, stores the full
request and delivery history, forwards it to your destination with retries
and backoff, and gives you an API (and an MCP server) to find out exactly
what happened to any given delivery.

**Read the [write-up](./WRITEUP.md)** for the design decisions and the
measurements behind them — the unique-index idempotency guard, the atomic
claim, why the attempts array is capped at 20, the ESR index ordering, and
the load test results. **Read the [PRD](./PRD.md)** for the original design
spec and what was deliberately left out.

## Why

Webhook integrations fail in ways that are hard to debug after the fact:
a delivery silently retries into a dead end, a destination rate-limits you
and you retry too fast anyway, two workers race on the same delivery, an
outage kills a few hundred deliveries and replaying them one at a time is
tedious. This project exists to make all of that inspectable and correct —
not just "receive a POST and call a URL."

## What it does

- **Verifies signatures** for Stripe, GitHub, and a generic HMAC scheme —
  timing-safe comparison, replay-window rejection.
- **Never loses or duplicates a delivery.** Idempotency is enforced by a
  MongoDB unique index, not an application-level check — concurrent
  identical webhooks can't create duplicate records.
- **Delivers reliably.** A BullMQ-backed worker claims deliveries
  atomically, retries transient failures with jittered exponential
  backoff (honoring a destination's `Retry-After` header when it sends
  one), and gives up cleanly on permanent failures.
- **Recovers from outages.** Dead deliveries can be replayed individually
  or in bulk, scoped by endpoint and time range.
- **Isolates noisy destinations.** One slow or hung destination can't
  starve delivery to every other endpoint.
- **Is fully observable.** Prometheus metrics, and a single Jaeger trace
  spanning a delivery from ingest through its final attempt.
- **Notices when webhooks stop.** An endpoint can opt into an activity
  schedule; if nothing arrives within its threshold during active hours,
  one alert fires to your chat webhook, and one more when traffic is back.
- **Is debuggable by an agent, not just a human.** An MCP server exposes
  the same lookups (and a guarded replay action) as tools.

## Duplicates, ordering and silent gaps

**Duplicates.** Every webhook gets an idempotency key scoped to its
endpoint, so the same provider event sent to two endpoints is stored
twice (once each), and a retry to the same endpoint is answered
`duplicate: true` without a second record. The key comes from the
provider's event ID: Stripe's body `id`, GitHub's `X-GitHub-Delivery`,
and for the generic scheme the Standard Webhooks `webhook-id` header.
Override it per endpoint with `event_id_source`
(`{from:"header",name}`, `{from:"body",path}` or `{from:"none"}`). With
no ID, the key is a hash of the body, without the signature timestamp,
so a sender that re-signs each retry still dedupes. One limit: a retry
that straddles the provider's signature tolerance window is rejected as
too old before deduplication can see it. Changing `event_id_source` on a live
endpoint changes how keys are built, so one retry that straddles the
change can get through as new.

**Forwarding.** Each forward carries Standard Webhooks headers:
`webhook-id` is the delivery's ID, the same on every retry and replay,
so your receiver can dedupe on it; `webhook-signature` is added when a
destination has a `signing_secret_ref` (the name of an env var holding a
`whsec_` secret). Original headers are passed through except hop-by-hop
headers, `host`, `content-length`, `authorization`, `cookie`, the
provider's signature headers, incoming `webhook-*` headers, and any
incoming `x-inspector-*` header (so a sender can't spoof the ones below).

**Ordering — this is not a FIFO queue.** No provider guarantees order,
and retries reorder anything that started in order, so the inspector
never reorders or drops. With `ordering` set (`{preset:"stripe"}`,
`{preset:"shopify"}`, or an explicit `{key, occurred_at}`), forwards add
`x-inspector-ordering-key`, `x-inspector-occurred-at` and
`-occurred-at-source` (`provider`, or `received` when the provider gives
no time), plus `x-inspector-superseded: true` when a newer delivery for
the same key was already delivered. Your receiver should apply
**newest-wins**: store the occurred-at per key and ignore anything
older, or refetch the current state from the provider's API. For action-style
handlers (send an email, charge a card), dedupe on the business action
itself, e.g. a unique constraint on `(order_id, action)`, since two
different events can legitimately ask for the same action.

**Silent gaps.** Set `activity_schedule` on an endpoint: a timezone,
weekly active windows (local wall-clock, may cross midnight), an
active-hours threshold in minutes, an optional off-hours threshold, an
optional `alert_url` (else `GAP_ALERT_URL`) and an optional
`muted_until`. The worker checks every minute; a Gap fires one
`gap_alert.fired` and later one `gap_alert.resolved` (signed when
`GAP_ALERT_SIGNING_SECRET` is set). Rejected (401) and duplicate
webhooks don't count as activity, so a rotated provider secret shows up
as a Gap. With neither `alert_url` nor `GAP_ALERT_URL`, the alert is
still recorded and shown in the monitor view, but its notification is
dropped with a warning; setting a URL later doesn't resend it. Set `GAP_MONITOR_HEARTBEAT_URL` to have an external
dead-man's-switch watch the monitor itself.

**Behaviour changes for existing endpoints** (no opt-in needed): keys are
scoped per endpoint; generic endpoints prefer `webhook-id` and fall back
to a timestamp-free body hash; forwards carry the headers above. Every
other new field is opt-in, and endpoint responses show the resolved
settings in an `effective` block.

## Quick start

```bash
git clone https://github.com/saumya010/webhook-inspector.git
cd webhook-inspector
docker compose up --build
```

That starts the API, the delivery worker, MongoDB, Redis, Jaeger,
Prometheus, and Grafana.

```bash
# health checks
curl http://localhost:3000/healthz
curl http://localhost:3000/readyz

# register an endpoint to receive webhooks at
curl -X POST http://localhost:3000/api/endpoints \
  -H "Authorization: Bearer dev-local-key" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My App",
    "slug": "my-app",
    "provider": "generic_hmac",
    "verification": { "secret_ref": "WEBHOOK_SECRET_MY_APP" },
    "destinations": [{ "url": "https://example.com/webhooks", "enabled": true }]
  }'

# point your provider at:
#   POST http://localhost:3000/ingest/my-app
```

Something sending it will now show up at `GET /api/deliveries`, with its
full attempt history at `GET /api/deliveries/:id`.

| Dashboard | URL |
|---|---|
| Jaeger (traces) | http://localhost:16686 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3002 |

Local dev without Docker: `npm install`, copy `.env.example` to `.env`, run
MongoDB on `27017`, then `npm run dev` (and `npm run worker:dev` for the
delivery worker in a second terminal).

## API

| | |
|---|---|
| `POST /ingest/:slug` | Where providers send webhooks. Public — the signature is the credential. |
| `GET/POST/PATCH /api/endpoints` | Manage endpoints |
| `GET /api/deliveries` | List/filter deliveries (cursor-paginated) |
| `GET /api/deliveries/:id` | Full detail, including attempt history |
| `POST /api/deliveries/:id/replay` | Re-queue one delivery |
| `POST /api/deliveries/replay-bulk` | Re-queue many dead deliveries at once, scoped by endpoint/time range |
| `GET /api/deliveries/stats` | Aggregated counts by status |
| `GET /api/monitor/endpoints` | Silent-gap view: last seen, threshold now, silence, open alert, monitor health |
| `GET /metrics` | Prometheus exposition (also on the worker, port `3001`) |

All `/api/*` routes require `Authorization: Bearer <API_KEY>` (set via the
`API_KEY` env var; defaults to `dev-local-key` locally).

## MCP server

For an LLM agent to triage deliveries directly:

```bash
npm run mcp
# or
docker compose run --rm mcp
```

Exposes `list_endpoints`, `find_deliveries`, `get_delivery`,
`delivery_stats`, `list_endpoint_activity`, `replay_delivery`, and
`replay_dead_deliveries` as MCP
tools over stdio.

## Testing it

```bash
npm run typecheck
npm test            # 159 Vitest unit tests
```

Load test results (sustained ingest, burst, delivery throughput under a
simulated slow destination) are in [`k6/RESULTS.md`](./k6/RESULTS.md).

## Stack

TypeScript (strict), Fastify, the official MongoDB driver (deliberately not
an ODM), BullMQ/Redis, OpenTelemetry, Prometheus/Grafana, the MCP SDK.
Docker Compose for everything. No Kubernetes, no Kafka, no multi-tenancy —
see the PRD's non-goals for why.

## License

MIT
