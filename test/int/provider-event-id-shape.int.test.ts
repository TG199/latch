import { describe, it, expect, beforeEach } from "@jest/globals";
import { randomUUID } from "node:crypto";

import { query } from "../../src/db/pool.js";
import { resetDatabase } from "./helper.js";

async function seedSource(): Promise<{ projectId: string; sourceId: string }> {
  const projectId = randomUUID();
  const sourceId = randomUUID();
  await query(`INSERT INTO projects (id, name) VALUES ($1, $2)`, [
    projectId,
    "shape-test-project",
  ]);
  await query(
    `INSERT INTO sources (id, project_id, name, ingest_token)
         VALUES ($1, $2, $3, $4)`,
    [sourceId, projectId, "shape-test-source", randomUUID()],
  );
  return { projectId, sourceId };
}

function dedupeKeyFor(i: number): string {
  return i.toString(16).padStart(64, "0");
}

async function tryInsertEvent(
  projectId: string,
  sourceId: string,
  providerEventId: string | null,
  dedupeSeed: number,
): Promise<void> {
  await query(
    `INSERT INTO events
            (id, project_id, source_id, dedupe_key, provider_event_id,
             body_size, body_sha256, expires_at)
         VALUES ($1, $2, $3, $4, $5, 0, $6, NOW() + interval '1 day')`,
    [
      randomUUID(),
      projectId,
      sourceId,
      dedupeKeyFor(dedupeSeed),
      providerEventId,
      "0".repeat(64),
    ],
  );
}

describe("events.provider_event_id_shape check constraint", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("rejects values that don't match the shape regex", async () => {
    const { projectId, sourceId } = await seedSource();

    const badValues = [
      "has space",
      "has\nnewline",
      'has"quote',
      "<script>",
      "a;b",
      "a".repeat(129),
      "",
      " evt_1",
    ];

    let seed = 0;
    for (const value of badValues) {
      await expect(
        tryInsertEvent(projectId, sourceId, value, seed++),
      ).rejects.toThrow(/events_provider_event_id_shape/);
    }

    const count = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    expect(count.rows[0]?.n).toBe(0);
  });

  it("accepts values that match the shape regex", async () => {
    const { projectId, sourceId } = await seedSource();

    const goodValues = [
      "evt_1MxYz2K9n5HqWq0Vb3d5P8z2",
      "pay_1234567890",
      "flw-ref-abc-123",
      "github-uuid-1234-5678-90ab-cdef",
      "a",
      "a".repeat(128),
      "with.dot:and_under-dash",
    ];

    let seed = 0;
    for (const value of goodValues) {
      await tryInsertEvent(projectId, sourceId, value, seed++);
    }

    const count = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    expect(count.rows[0]?.n).toBe(goodValues.length);
  });

  it("accepts NULL provider_event_id", async () => {
    const { projectId, sourceId } = await seedSource();

    await tryInsertEvent(projectId, sourceId, null, 1);

    const row = await query<{ provider_event_id: string | null }>(
      "SELECT provider_event_id FROM events",
    );
    expect(row.rows[0]?.provider_event_id).toBeNull();
  });
});
