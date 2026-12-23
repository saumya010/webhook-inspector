# Webhook Delivery Inspector

Receives webhooks from providers, verifies and stores them, forwards them to destinations reliably, and watches for endpoints that have gone quiet.

## Gap monitoring

**Activity Schedule**:
An endpoint's declared expectation of when its provider sends webhooks, and how long silence may last before it counts as a problem. Endpoints without one are not monitored.
_Avoid_: monitor config, heartbeat settings

**Active Window**:
A recurring weekly span, in the endpoint's local time, during which events are expected; may cross midnight.
_Avoid_: business hours, active hours

**Silence Threshold**:
The longest stretch without a new delivery that is acceptable; an Activity Schedule has one for inside Active Windows and, optionally, one for outside them.
_Avoid_: timeout, max gap, heartbeat interval

**Last Seen**:
When the endpoint's most recent stored delivery was received. Rejected (failed-signature) requests and duplicates don't move it.
_Avoid_: last event, last heartbeat

**Gap**:
A stretch since Last Seen that exceeds the Silence Threshold applying at that moment.
_Avoid_: outage, silence, downtime

**Gap Alert**:
The record of one Gap, open from when it fires until it resolves; an endpoint has at most one open Gap Alert.
_Avoid_: incident, alarm

**Fired notification** / **Resolved notification**:
The outbound messages sent when a Gap Alert opens and when deliveries resume; exactly one of each per Gap Alert.
_Avoid_: page, reminder

**Mute**:
A temporary suppression of an endpoint's gap monitoring, for expected silence such as provider maintenance.
_Avoid_: snooze, silence

## Deduplication

**Event ID**:
The provider's own stable identifier for one event, unchanged across the provider's retries (e.g. Stripe `evt_…`, `X-GitHub-Delivery`, `webhook-id`).
_Avoid_: message id, request id

**Delivery**:
The service's stored record of one distinct received event, with its request and every forwarding attempt; its id is what downstream receivers see as `webhook-id`.
_Avoid_: request, message, webhook (when meaning the stored record)

## Ordering

**Ordering Key**:
The identity of the provider-side thing whose successive versions must not be applied out of order, e.g. one subscription or one order.
_Avoid_: partition key, sequence key

**Occurred-At**:
When the provider says the change happened, as opposed to when the service received the webhook.
_Avoid_: event time, timestamp (ambiguous with the signature timestamp)

**Superseded**:
Said of a Delivery when a newer Delivery for the same Ordering Key has already been delivered; it is still forwarded, marked as such.
_Avoid_: stale, obsolete

## Watching the monitor

**Monitor Heartbeat**:
The periodic ping the gap monitor sends to an external watcher after each successful check, so that the monitor itself going silent is noticed elsewhere.
_Avoid_: dead man's switch, health check, liveness probe
