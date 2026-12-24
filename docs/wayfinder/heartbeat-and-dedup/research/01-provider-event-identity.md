# Research 01: How providers identify events, sign retries, and signal order

Ticket: "How do providers identify events, sign retries, and signal order?"
Sources: official provider docs, the Standard Webhooks spec, and the IETF datatracker only. Fetched 2026-12-23.
Anything a source does not say is marked **unconfirmed**.

## Summary

| Provider | Event ID location | Retry keeps ID? | Retry re-signs with a fresh timestamp? | Ordering promise | Order field |
|---|---|---|---|---|---|
| Stripe | body `id` (`evt_…`) | Yes (dedup by event ID is the documented method) | **Yes**: new `t=` and new signature on every attempt | **None**: "doesn't guarantee" order | None reliable: `created` is in seconds, and Stripe says not to use it for ordering. Re-fetch the object instead. |
| GitHub | header `X-GitHub-Delivery` (GUID) | Yes, for manual redelivery (same header value). GitHub does **not** retry automatically. | No timestamp is signed (HMAC is over the body only), so a redelivery carries the same body signature. The "same signature" part is an inference. | **None**: "may deliver… in a different order" | Timestamps inside the payload (these differ by event type) |
| Shopify | header `X-Shopify-Webhook-Id` (per delivery). `X-Shopify-Event-Id` links the deliveries from one merchant action. | Yes: "retries keep the same `X-Shopify-Webhook-Id`" | Docs say the "HTTP signatures change" on retry. The documented HMAC is over the body only, so what changes is **unconfirmed**. | **None** within a topic or across topics | `X-Shopify-Triggered-At` header, or `updated_at` in the payload |
| Standard Webhooks / Svix | header `webhook-id` (`svix-id`) | Yes: "remains the same no matter how many times… retried" | **Yes**: `webhook-timestamp` is the attempt time and is "updated" on each retry. It is part of the signed content, so the signature changes too. | Not addressed (no promise) | payload `timestamp` field (when the event occurred) |
| Slack Events API (generic-HMAC example) | body `event_id` | **Unconfirmed**: docs don't say. Retries are marked by `x-slack-retry-num`. | **Unconfirmed**: docs don't say whether `X-Slack-Request-Timestamp` is refreshed per retry | Not addressed. Described as best-effort. | body `event_time` (described as dispatch time) |

**What this means for `src/verification/idempotency.ts`.** The generic key is `sha256(slug + rawBody + x-webhook-timestamp)`. The repo's generic scheme signs `${timestamp}.${rawBody}` (`src/verification/schemes.ts`), the same shape as Stripe and Standard Webhooks. Both of those refresh the timestamp on every retry. A sender that follows that convention gives each retry of one event a **different** generic key, so retries are not deduplicated. The timestamp marks the delivery attempt, not the event. Using it in an identity key gives you attempt identity. Options, in order of preference:
1. If the sender provides a stable ID header (`webhook-id`, or a configurable header name), use it.
2. Otherwise, hash only `slug + rawBody`. Identical bodies then collapse, which is usually right because most payloads carry their own ID or timestamp.
3. Keep the timestamp only if the sender is documented to reuse it on retries.

## (a)–(c) Per provider

### Stripe
- **ID:** the Event object's `id` in the body. "You can guard against duplicated event receipts by logging the event IDs you've processed." Stripe also notes: "In some cases, two separate Event objects are generated and sent. To identify these duplicates, use the ID of the object in `data.object` along with the `event.type`." So `body.id` does not catch every duplicate. — https://docs.stripe.com/webhooks (Handle duplicate events)
- **Retries:** automatic, for up to 3 days with exponential backoff in live mode. Manual resend works for 15 days (Dashboard) or 30 days (CLI). — https://docs.stripe.com/webhooks (Automatic retries / Manual retries)
- **Re-signing:** "Stripe generates the timestamp and signature each time we send an event to your endpoint. If Stripe retries an event… then we generate a new signature and timestamp for the new delivery attempt." Also, `t` "doesn't represent when the event itself was generated. Use this value only for signature verification." — https://docs.stripe.com/webhooks (Preventing replay attacks; Verify manually)
- **Ordering:** "Stripe doesn't guarantee the delivery of events in the order that they're generated… Snapshot events record `created` in seconds, so distinct events can share a timestamp. Don't use `created` to determine event order or whether you've already processed an event." Stripe recommends using the API to retrieve missing or current objects. — https://docs.stripe.com/webhooks (Event ordering)
- **Repo mapping:** `stripe:${body.id}` is correct, and it survives retries. Stripe's ordering example is `customer.subscription.created` → `invoice.*`. That matches the out-of-order scenario in scope.

### GitHub
- **ID:** `X-GitHub-Delivery`: "A globally unique identifier (GUID) to identify the event." There is no timestamp header. `X-Hub-Signature-256` is "the HMAC hex digest of the request body". — https://docs.github.com/en/webhooks/webhook-events-and-payloads (Delivery headers)
- **Retries:** "GitHub does not automatically redeliver failed deliveries." — https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries. On manual redelivery: "If you request a redelivery, the `X-GitHub-Delivery` header will be the same as in the original delivery." — https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks
- **Re-signing:** no timestamp is involved. The signature covers only the body, so it stays the same if the body is byte-identical. That last point is an inference; GitHub doesn't state it.
- **Ordering:** "GitHub may deliver webhooks in a different order than the order in which the events took place… you should use the timestamps that are included in the delivery payload." — https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/troubleshooting-webhooks
- **Repo mapping:** `github:${x-github-delivery}` is correct. One consequence for heartbeat: GitHub has no automatic retry, so a receiver outage causes permanent loss until someone redelivers manually. That makes gap alerting more valuable for GitHub than for others.

### Shopify
- **ID:** `X-Shopify-Webhook-Id` identifies one delivery: "Use `X-Shopify-Webhook-Id` to deduplicate individual deliveries." `X-Shopify-Event-Id` is shared across subscriptions for the same merchant action: "Use `X-Shopify-Event-Id` to correlate deliveries that originated from the same merchant action." — https://shopify.dev/docs/apps/build/webhooks/ignore-duplicates, https://shopify.dev/docs/apps/build/webhooks/subscribe/https
- **Retries:** "retries 8 times over the next 4 hours". After 8 consecutive failures, an Admin-API subscription is deleted. "Retries keep the same `X-Shopify-Webhook-Id`, even when their HTTP signatures change." — https://shopify.dev/docs/apps/build/webhooks/ignore-duplicates
- **Re-signing:** the HMAC (`X-Shopify-Hmac-Sha256`) is generated from "your app's client secret and the raw request body". No timestamp is mentioned. — https://shopify.dev/docs/apps/build/webhooks/subscribe/https. The docs say signatures change on retry, but they don't say what changes. **Unconfirmed.**
- **Ordering:** "Shopify doesn't guarantee ordering within a topic, or across different topics for the same resource." The docs recommend `X-Shopify-Triggered-At` or payload `updated_at` "to organize webhooks". They also recommend reconciliation jobs because "Webhook delivery isn't always guaranteed." — https://shopify.dev/docs/apps/build/webhooks/best-practices
- **Note:** the newer "Events" delivery format uses unprefixed `Shopify-Webhook-Id`, `Shopify-Triggered-At` and `Shopify-Hmac-Sha256` (shown in an example only). — https://shopify.dev/docs/apps/build/webhooks/subscribe/https
- **Repo mapping:** there is no Shopify scheme today. Under `generic_hmac` its key would be body hash + an empty timestamp, which works but ignores the real ID.

### Standard Webhooks (and Svix, its reference implementation)
- **ID:** `webhook-id` header. The ID "remains the same no matter how many times a webhook that has failed is retried". It "is often used as an idempotency key". Consumers should "Use the `webhook-id` header as an idempotency key". — https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
- **Re-signing:** "Every time an attempt is retried the timestamp of the attempt is updated." The signed content is `msg_id.timestamp.payload`, so a retry carries a new signature. The spec doesn't say "re-signed" in words; this follows from the signed content. — same URL. Svix: the ID "will be the same when the same webhook is being resent", and Svix "sends the timestamp of the attempt in the `svix-timestamp` header". — https://docs.svix.com/receiving/verifying-payloads/how-manual
- **Retry schedule (Svix):** immediately, then 5s, 5m, 30m, 2h, 5h, 10h, 10h. — https://docs.svix.com/retries
- **Ordering:** neither the spec nor the Svix retries page makes any ordering promise. The payload `timestamp` is "the timestamp of when the event occurred (not necessarily the same of when it was delivered)". — spec URL above
- **Repo mapping:** this is the closest public match to the repo's generic scheme. It shows that putting the attempt timestamp in the key breaks dedup.

### Slack Events API (generic-HMAC example)
- **ID:** body `event_id`: "A unique identifier for this specific event, globally unique across all workspaces." `event_time` is "The epoch timestamp in seconds indicating when this event was dispatched." — https://docs.slack.dev/apis/events-api/
- **Retries:** up to 3 retries (nearly immediately, then after 1 minute, then after 5 minutes). Each retry is marked by `x-slack-retry-num` and `x-slack-retry-reason`. With Delayed Events enabled, retries continue hourly for 24 hours. A receiver can stop retries with `x-slack-no-retry: 1`. — https://docs.slack.dev/apis/events-api/, https://docs.slack.dev/changelog/2026/02/05/retry-events-feature/
- **Retry keeps `event_id`?** **Unconfirmed.** The docs don't state it, though the "this specific event" wording implies it.
- **Re-signing:** the signature is `v0=HMAC(v0:{X-Slack-Request-Timestamp}:{body})`, and the example uses a 5-minute tolerance. Whether a retry gets a fresh timestamp is **unconfirmed**. — https://docs.slack.dev/authentication/verifying-requests-from-slack/
- **Ordering:** not addressed. The API is described as best-effort. — https://docs.slack.dev/apis/events-api/

## (d) Outbound conventions for passing dedup identity downstream

- **Standard Webhooks `webhook-id` (+ `webhook-timestamp`, `webhook-signature`).** This is the de-facto webhook convention. The ID is stable across retries, and receivers are told to use it as the idempotency key. If the inspector forwards with `webhook-id = <stored idempotency key or delivery id>` and signs `id.timestamp.body`, any Standard Webhooks library can verify and dedup the request. — https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
- **IETF `Idempotency-Key` header** (draft-ietf-httpapi-idempotency-key-header). Latest revision is **-09** (21 Nov 2026). It is an active WG document in httpapi with IESG state "I-D Exists", so it is **not yet an RFC**. The value is an RFC 9651 Structured Field String, e.g. `Idempotency-Key: "8e03978e-…"`. Keys must be unique and must not be reused with a different payload. — https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/. The draft targets client→API requests (POST/PATCH), not webhooks specifically. Sending it on forwarded webhooks is allowed but goes beyond the draft's examples.
- **Stripe API `Idempotency-Key`** (the widely copied prior art). Up to 255 characters. Keys are removed after at least 24 hours. Reusing a key with different parameters errors. — https://docs.stripe.com/api/idempotent_requests
- **Pass-through of provider IDs** (e.g. keeping `X-GitHub-Delivery` or `X-Shopify-Webhook-Id` when forwarding). No standard covers this, so it is a design choice, not a convention.

Recommendation for the forwarder: send `webhook-id` as the primary identity and optionally mirror it as `Idempotency-Key` (quoted sf-string). Both carry a value that is stable across the inspector's own retries.
