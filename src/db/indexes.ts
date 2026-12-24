import type { Db } from "mongodb";

/**
 * Index design is documented in PRD §5.5. Two decisions worth re-reading
 * before touching this file:
 *
 * - { status: 1, next_retry_at: 1 } follows ESR (Equality field before
 *   Range field). The retry scanner queries status == 'queued' with
 *   next_retry_at <= now — reversing the key order breaks the seek.
 * - The sparse index on request.body_parsed.type only indexes documents
 *   where that field exists (not every provider sets `type`). A dense
 *   index here would be mostly empty space.
 */
export async function ensureIndexes(db: Db): Promise<void> {
  const deliveries = db.collection("deliveries");
  const endpoints = db.collection("endpoints");
  const gapAlerts = db.collection("gap_alerts");

  await Promise.all([
    // At most one firing Gap Alert per endpoint (ADR 0001): firing is an
    // insert, and a second leader racing to fire the same Gap gets E11000.
    gapAlerts.createIndex(
      { endpoint_id: 1 },
      { unique: true, partialFilterExpression: { state: "firing" }, name: "uniq_firing_gap_alert" },
    ),
    // Scoped per endpoint: the same provider event (e.g. one Stripe evt_…)
    // legitimately arrives at several endpoints. A global unique key made the
    // second endpoint's copy look like a duplicate and silently dropped it.
    deliveries.createIndex(
      { endpoint_id: 1, idempotency_key: 1 },
      { unique: true, name: "uniq_endpoint_idempotency_key" },
    ),
    deliveries.createIndex({ endpoint_id: 1, received_at: -1 }, { name: "by_endpoint_recent" }),
    deliveries.createIndex({ status: 1, next_retry_at: 1 }, { name: "retry_scanner_esr" }),
    deliveries.createIndex(
      { endpoint_id: 1, status: 1, received_at: -1 },
      { name: "filtered_list" },
    ),
    deliveries.createIndex(
      { "verification.status": 1, received_at: -1 },
      {
        name: "failed_verification_partial",
        partialFilterExpression: { "verification.status": "failed" },
      },
    ),
    deliveries.createIndex({ trace_id: 1 }, { name: "by_trace_id", sparse: true }),
    deliveries.createIndex(
      { expires_at: 1 },
      { name: "ttl_expiry", expireAfterSeconds: 0 },
    ),
    deliveries.createIndex(
      { "request.body_parsed.type": 1 },
      { name: "by_provider_event_type_sparse", sparse: true },
    ),
    // Per-Ordering-Key history in true order, and the worker's "is there a
    // newer delivered one?" superseded lookup. Partial: most endpoints have
    // no ordering config, so most deliveries have no ordering field.
    deliveries.createIndex(
      { endpoint_id: 1, "ordering.key": 1, "ordering.occurred_at": 1 },
      { name: "by_ordering_key", partialFilterExpression: { "ordering.key": { $exists: true } } },
    ),
    endpoints.createIndex({ slug: 1 }, { unique: true, name: "uniq_slug" }),
  ]);

  // Only after the scoped index exists (awaited above): dropping first would
  // leave a window with no uniqueness guarantee at all.
  await dropIndexIfExists(deliveries, "uniq_idempotency_key");
}

async function dropIndexIfExists(
  collection: ReturnType<Db["collection"]>,
  name: string,
): Promise<void> {
  if (!(await collection.indexExists(name))) return;
  try {
    await collection.dropIndex(name);
  } catch (err) {
    // Another replica starting at the same moment may have dropped it first.
    if ((err as { code?: number }).code !== 27) throw err; // 27 = IndexNotFound
  }
}
