import { describe, it, expect } from "vitest";
import type { Db } from "mongodb";
import { ensureIndexes } from "../src/db/indexes.js";

type Call =
  | { op: "create"; coll: string; keys: Record<string, unknown>; opts: Record<string, unknown> }
  | { op: "drop"; coll: string; name: string };

// Mongo is the system boundary here: a recording fake stands in for the Db so
// the test asserts on what ensureIndexes asks Mongo to do, in what order.
function fakeDb(existingIndexNames: string[]) {
  const calls: Call[] = [];
  const db = {
    collection: (coll: string) => ({
      createIndex: async (keys: Record<string, unknown>, opts: Record<string, unknown>) => {
        calls.push({ op: "create", coll, keys, opts });
        return opts.name;
      },
      indexExists: async (name: string) => existingIndexNames.includes(name),
      dropIndex: async (name: string) => {
        if (!existingIndexNames.includes(name)) throw new Error(`index not found: ${name}`);
        calls.push({ op: "drop", coll, name });
      },
    }),
  } as unknown as Db;
  return { db, calls };
}

describe("ensureIndexes — endpoint-scoped idempotency", () => {
  it("creates a unique {endpoint_id, idempotency_key} index", async () => {
    const { db, calls } = fakeDb([]);
    await ensureIndexes(db);
    const scoped = calls.find(
      (c) => c.op === "create" && c.coll === "deliveries" && c.opts.name === "uniq_endpoint_idempotency_key",
    );
    expect(scoped).toMatchObject({
      keys: { endpoint_id: 1, idempotency_key: 1 },
      opts: { unique: true },
    });
  });

  it("no longer creates the global uniq_idempotency_key index", async () => {
    const { db, calls } = fakeDb([]);
    await ensureIndexes(db);
    expect(calls.some((c) => c.op === "create" && c.opts.name === "uniq_idempotency_key")).toBe(false);
  });

  it("drops the old global index only after the scoped one exists", async () => {
    const { db, calls } = fakeDb(["uniq_idempotency_key"]);
    await ensureIndexes(db);
    const createAt = calls.findIndex((c) => c.op === "create" && c.opts.name === "uniq_endpoint_idempotency_key");
    const dropAt = calls.findIndex((c) => c.op === "drop" && c.name === "uniq_idempotency_key");
    expect(createAt).toBeGreaterThanOrEqual(0);
    expect(dropAt).toBeGreaterThan(createAt);
  });

  it("starts cleanly on a fresh database with no old index to drop", async () => {
    const { db, calls } = fakeDb([]);
    await expect(ensureIndexes(db)).resolves.toBeUndefined();
    expect(calls.some((c) => c.op === "drop")).toBe(false);
  });
});

describe("ensureIndexes — ordering", () => {
  it("creates a partial index for per-key history and the superseded lookup", async () => {
    const { db, calls } = fakeDb([]);
    await ensureIndexes(db);
    expect(calls.find((c) => c.op === "create" && c.opts.name === "by_ordering_key")).toMatchObject({
      coll: "deliveries",
      keys: { endpoint_id: 1, "ordering.key": 1, "ordering.occurred_at": 1 },
      opts: { partialFilterExpression: { "ordering.key": { $exists: true } } },
    });
  });
});

describe("ensureIndexes — gap alerts", () => {
  it("allows at most one firing Gap Alert per endpoint (ADR 0001)", async () => {
    const { db, calls } = fakeDb([]);
    await ensureIndexes(db);
    expect(calls.find((c) => c.op === "create" && c.opts.name === "uniq_firing_gap_alert")).toMatchObject({
      coll: "gap_alerts",
      keys: { endpoint_id: 1 },
      opts: { unique: true, partialFilterExpression: { state: "firing" } },
    });
  });
});
