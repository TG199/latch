import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  jest,
} from "@jest/globals";
import request from "supertest";
import type { Express } from "express";
import { createHash, createHmac, randomUUID } from "node:crypto";

import { createApp } from "../../src/app.js";
import { config } from "../../src/config/env.js";
import { createSecrets } from "../../src/crypto/bootstrap.js";
import type { Secrets } from "../../src/crypto/bootstrap.js";
import { checkDatabase } from "../../src/db/health.js";
import { query, pool } from "../../src/db/pool.js";
import { resetDatabase } from "./helper.js";
import { logger } from "../../src/logger.js";

let app: Express;
let secrets: Secrets;

const VALID_TOKEN = "AAAAAAAAAAAAAAAAAAAAAA";
const INACTIVE_TOKEN = "BBBBBBBBBBBBBBBBBBBBBB";
const UNKNOWN_TOKEN = "CCCCCCCCCCCCCCCCCCCCCC";
const SIGNING_SECRET = "whsec_test_dummy_secret_value";
const SIGNATURE_HEADER = "x-webhook-signature";

function sign(secret: string, body: Buffer | string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function seedSource(
  token: string,
  isActive: boolean,
  signingSecret: string | null = null,
  provider: string = "generic",
): Promise<{ projectId: string; sourceId: string }> {
  const projectId = randomUUID();
  const sourceId = randomUUID();
  await query(`INSERT INTO projects (id, name) VALUES ($1, $2)`, [
    projectId,
    "ingest-test-project",
  ]);

  const encryptedSecret =
    signingSecret === null
      ? null
      : Buffer.from(await secrets.encrypt(signingSecret));

  await query(
    `INSERT INTO sources (id, project_id, name, ingest_token, is_active, signing_secret, provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      sourceId,
      projectId,
      "ingest-test-source",
      token,
      isActive,
      encryptedSecret,
      provider,
    ],
  );

  return { projectId, sourceId };
}

async function seedDestination(
  projectId: string,
  isActive: boolean,
): Promise<string> {
  const destId = randomUUID();
  const secret = Buffer.from(await secrets.encrypt("whsec_dest_dummy"));
  await query(
    `INSERT INTO destinations
            (id, project_id, name, url, signing_secret, is_active)
        VALUES( $1, $2, $3, $4, $5, $6)`,
    [
      destId,
      projectId,
      "test-dest",
      "https://example.com/hook",
      secret,
      isActive,
    ],
  );
  return destId;
}

async function seedRoute(
  projectId: string,
  sourceId: string,
  destinationId: string,
  isEnabled: boolean,
): Promise<void> {
  await query(
    `INSERT INTO routes (project_id, source_id, destination_id, is_enabled)
        VALUES ($1, $2, $3, $4)`,
    [projectId, sourceId, destinationId, isEnabled],
  );
}

beforeAll(async () => {
  secrets = await createSecrets(config);
  app = createApp({
    checks: { database: checkDatabase },
    trustProxy: 0,
    secrets,
  });
});

beforeEach(async () => {
  await resetDatabase();
});

//no signing_secret on the sources (null)

describe("POST /in/:ingestToken", () => {
  it("valid token, small body → 200 with created event", async () => {
    await seedSource(VALID_TOKEN, true);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .send('{"a":1}');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });
    expect(typeof res.body.eventId).toBe("string");
  });

  it("valid token, no body → 200 with created event and body_size 0", async () => {
    await seedSource(VALID_TOKEN, true);

    const res = await request(app).post(`/in/${VALID_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });

    const row = await query<{ body_size: number }>(
      "SELECT body_size FROM events WHERE id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.body_size).toBe(0);
  });

  it("unknown token → 404 application/json", async () => {
    const res = await request(app).post(`/in/${UNKNOWN_TOKEN}`);
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
  });

  it("inactive source → 404", async () => {
    await seedSource(INACTIVE_TOKEN, false);
    const res = await request(app).post(`/in/${INACTIVE_TOKEN}`);
    expect(res.status).toBe(404);
  });

  it("unknown-token 404 and inactive-source 404 are byte-for-byte identical", async () => {
    await seedSource(INACTIVE_TOKEN, false);

    const unknown = await request(app).post(`/in/${UNKNOWN_TOKEN}`);
    const inactive = await request(app).post(`/in/${INACTIVE_TOKEN}`);

    expect(unknown.status).toBe(inactive.status);
    expect(unknown.text).toBe(inactive.text);
    expect(unknown.headers["content-type"]).toBe(
      inactive.headers["content-type"],
    );
    expect(unknown.headers["content-length"]).toBe(
      inactive.headers["content-length"],
    );
  });

  it("body over 1 MB → 413 (not 500)", async () => {
    await seedSource(VALID_TOKEN, true);

    const big = Buffer.alloc(1_048_577, 0x61);
    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/octet-stream")
      .send(big);

    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
  });
});

// HMAC verification on sources with a signing_secret

describe("POST /in/:ingestToken Hmac verification", () => {
  it("correctly signed request → 200", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"hello":"world"}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });
    expect(typeof res.body.eventId).toBe("string");
  });

  it("correctly signed request with empty body → 200", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const sig = sign(SIGNING_SECRET, Buffer.alloc(0));

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set(SIGNATURE_HEADER, sig);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });
  });

  it("missing signature header → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .send(Buffer.from('{"hello":"world"}'));

    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ status: 401, code: "UNAUTHORIZED" });
  });

  it("wrong signature value (right length, wrong bytes) → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, "0".repeat(64))
      .send(Buffer.from('{"hello":"world"}'));

    expect(res.status).toBe(401);
  });

  it("signature with wrong length → 401 (not 500 from timingSafeEqual)", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, "deadbeef")
      .send(Buffer.from('{"hello":"world"}'));

    expect(res.status).toBe(401);
  });

  it("signature not hex → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, "not-a-hex-signature")
      .send(Buffer.from('{"hello":"world"}'));

    expect(res.status).toBe(401);
  });

  it("HMAC is over raw bytes, not parsed/re-serialized JSON", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const sigOverCompact = sign(SIGNING_SECRET, Buffer.from('{"a":1}'));

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sigOverCompact)
      .send(Buffer.from('{"a": 1}'));

    expect(res.status).toBe(401);
  });

  it("source with NULL signing_secret → 200 without any signature", async () => {
    await seedSource(VALID_TOKEN, true, null);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .send(Buffer.from('{"a":1}'));

    expect(res.status).toBe(200);
  });

  it("provider other than generic with signing_secret → 401 (fail closed)", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "stripe");

    const body = Buffer.from('{"a":1}');
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(401);
  });

  it("failed HMAC does not write to events", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, "0".repeat(64))
      .send(Buffer.from('{"a":1}'));

    const count = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    expect(count.rows[0]?.n).toBe(0);
  });
});
describe("POST /in/:ingestToken — transaction", () => {
  it("signed request with 1 enabled route creates event + payload + 1 delivery", async () => {
    const { projectId, sourceId } = await seedSource(
      VALID_TOKEN,
      true,
      SIGNING_SECRET,
    );
    const destId = await seedDestination(projectId, true);
    await seedRoute(projectId, sourceId, destId, true);

    const body = '{"hello":"world"}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });

    const events = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    const payloads = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM event_payloads",
    );
    const deliveries = await query<{ next_attempt_at: Date | null; n: number }>(
      `SELECT count(*)::int AS n,
                    max(next_attempt_at) AS next_attempt_at
             FROM deliveries`,
    );
    expect(events.rows[0]?.n).toBe(1);
    expect(payloads.rows[0]?.n).toBe(1);
    expect(deliveries.rows[0]?.n).toBe(1);
    expect(deliveries.rows[0]?.next_attempt_at).not.toBeNull();
  });

  it("same request again → duplicate with same eventId, no new rows", async () => {
    const { projectId, sourceId } = await seedSource(
      VALID_TOKEN,
      true,
      SIGNING_SECRET,
    );
    const destId = await seedDestination(projectId, true);
    await seedRoute(projectId, sourceId, destId, true);

    const body = '{"hello":"world"}';
    const sig = sign(SIGNING_SECRET, body);

    const first = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("created");

    const second = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      status: "duplicate",
      eventId: first.body.eventId,
    });

    const events = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    const payloads = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM event_payloads",
    );
    const deliveries = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deliveries",
    );
    expect(events.rows[0]?.n).toBe(1);
    expect(payloads.rows[0]?.n).toBe(1);
    expect(deliveries.rows[0]?.n).toBe(1);
  });

  it("multiple enabled routes → multiple deliveries", async () => {
    const { projectId, sourceId } = await seedSource(
      VALID_TOKEN,
      true,
      SIGNING_SECRET,
    );
    for (let i = 0; i < 3; i++) {
      const destId = await seedDestination(projectId, true);
      await seedRoute(projectId, sourceId, destId, true);
    }

    const body = '{"multi":true}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    const deliveries = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deliveries",
    );
    expect(deliveries.rows[0]?.n).toBe(3);
  });

  it("disabled route → no delivery for that route", async () => {
    const { projectId, sourceId } = await seedSource(
      VALID_TOKEN,
      true,
      SIGNING_SECRET,
    );
    const destId = await seedDestination(projectId, true);
    await seedRoute(projectId, sourceId, destId, false);

    const body = '{"disabled-route":1}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    const deliveries = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deliveries",
    );
    expect(deliveries.rows[0]?.n).toBe(0);
  });

  it("inactive destination → no delivery for that route", async () => {
    const { projectId, sourceId } = await seedSource(
      VALID_TOKEN,
      true,
      SIGNING_SECRET,
    );
    const destId = await seedDestination(projectId, false);
    await seedRoute(projectId, sourceId, destId, true);

    const body = '{"inactive-dest":1}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    const deliveries = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deliveries",
    );
    expect(deliveries.rows[0]?.n).toBe(0);
  });

  it("no routes → 0 deliveries, created path still succeeds", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"no-routes":1}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("created");
    const deliveries = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM deliveries",
    );
    expect(deliveries.rows[0]?.n).toBe(0);
  });

  it("expires_at = NOW() + config.retentionDays", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"exp":1}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    const row = await query<{ secs: number }>(
      `SELECT ROUND(EXTRACT(EPOCH FROM (expires_at - received_at)))::int AS secs
             FROM events WHERE id = $1`,
      [res.body.eventId],
    );
    expect(row.rows[0]?.secs).toBe(config.retentionDays * 86400);
  });

  it("body_sha256 matches SHA-256 of the request body", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"hash":"check"}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    const expected = createHash("sha256").update(body).digest("hex");
    const row = await query<{ body_sha256: string }>(
      "SELECT body_sha256 FROM events WHERE id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.body_sha256).toBe(expected);
  });

  it("event_payloads.body is byte-identical to the request body (binary)", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const binBody = Buffer.from([0xff, 0xfe, 0x00, 0x01]);
    const sig = sign(SIGNING_SECRET, binBody);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/octet-stream")
      .set(SIGNATURE_HEADER, sig)
      .send(binBody);

    expect(res.status).toBe(200);

    const row = await query<{ body: Buffer }>(
      "SELECT body FROM event_payloads WHERE event_id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.body).toBeDefined();
    expect(Buffer.compare(row.rows[0]!.body, binBody)).toBe(0);
  });

  it("provider_event_id is NULL for generic provider", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"pid":1}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    const row = await query<{ provider_event_id: string | null }>(
      "SELECT provider_event_id FROM events WHERE id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.provider_event_id).toBeNull();
  });

  it("two different bodies → 2 events (dedupe blocks identical only)", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body1 = '{"v":1}';
    const sig1 = sign(SIGNING_SECRET, body1);
    const r1 = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig1)
      .send(body1);

    const body2 = '{"v":2}';
    const sig2 = sign(SIGNING_SECRET, body2);
    const r2 = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig2)
      .send(body2);

    expect(r1.body.status).toBe("created");
    expect(r2.body.status).toBe("created");
    expect(r1.body.eventId).not.toBe(r2.body.eventId);

    const events = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    expect(events.rows[0]?.n).toBe(2);
  });
});
// Header redaction

describe("POST /in/:ingestToken — header redaction", () => {
  it("stores [REDACTED] for authorization and the raw value never hits the DB", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"hello":"redacted"}';
    const sig = sign(SIGNING_SECRET, body);
    const rawSecret = "Bearer raw-secret-token-xyz";

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Authorization", rawSecret)
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("created");

    const row = await query<{ headers: Record<string, unknown> }>(
      "SELECT headers FROM event_payloads WHERE event_id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.headers.authorization).toBe("[REDACTED]");

    const rawCheck = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM event_payloads
             WHERE event_id = $1 AND headers::text LIKE '%raw-secret-token-xyz%'`,
      [res.body.eventId],
    );
    expect(rawCheck.rows[0]?.n).toBe(0);
  });

  it("Title-Case Authorization is also redacted (case-insensitive)", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"hello":"redacted2"}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Authorization", "Bearer another-secret-abc")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);

    const row = await query<{ headers: Record<string, unknown> }>(
      "SELECT headers FROM event_payloads WHERE event_id = $1",
      [res.body.eventId],
    );

    expect(row.rows[0]?.headers.authorization).toBe("[REDACTED]");

    const rawCheck = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM event_payloads
             WHERE event_id = $1 AND headers::text LIKE '%another-secret-abc%'`,
      [res.body.eventId],
    );
    expect(rawCheck.rows[0]?.n).toBe(0);
  });

  it("cookie is redacted alongside non-sensitive headers preserved", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"hello":"redacted3"}';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Cookie", "session=raw-session-xyz")
      .set("X-Custom", "visible-value")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);

    const row = await query<{ headers: Record<string, unknown> }>(
      "SELECT headers FROM event_payloads WHERE event_id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.headers.cookie).toBe("[REDACTED]");
    expect(row.rows[0]?.headers["x-custom"]).toBe("visible-value");

    const rawCheck = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM event_payloads
             WHERE event_id = $1 AND headers::text LIKE '%raw-session-xyz%'`,
      [res.body.eventId],
    );
    expect(rawCheck.rows[0]?.n).toBe(0);
  });
});

// DB infra failures → 503 (not 500)

describe("POST /in/:ingestToken — DB infra → 503", () => {
  it("DB outage during source lookup → 503, no leak, no partial rows", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const body = '{"hello":"outage"}';
    const sig = sign(SIGNING_SECRET, body);

    const querySpy = jest.spyOn(pool, "query").mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
        code: "ECONNREFUSED",
      }),
    );
    const logSpy = jest.spyOn(logger, "error");

    try {
      const res = await request(app)
        .post(`/in/${VALID_TOKEN}`)
        .set("Content-Type", "application/json")
        .set(SIGNATURE_HEADER, sig)
        .send(body);

      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 503,
        code: "DATABASE_ERROR",
        message: "service unavailable",
      });

      // No leak of internal details in the response.
      const bodyText = JSON.stringify(res.body);
      expect(bodyText).not.toContain("ECONNREFUSED");
      expect(bodyText).not.toContain("127.0.0.1");

      // Real error reaches the logger (server-side).
      const dbLogCalls = logSpy.mock.calls.filter(
        (call) => call[0] === "database unavailable",
      );
      expect(dbLogCalls.length).toBeGreaterThanOrEqual(1);
      const ctx = dbLogCalls[0]?.[1] as
        { err?: { message?: string } } | undefined;
      expect(ctx?.err?.message).toContain("ECONNREFUSED");

      // No partial rows (source lookup failed before any write).
      const events = await query<{ n: number }>(
        "SELECT count(*)::int AS n FROM events",
      );
      expect(events.rows[0]?.n).toBe(0);
    } finally {
      querySpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("mid-transaction failure rolls back — no partial rows survive", async () => {
    const { projectId, sourceId } = await seedSource(
      VALID_TOKEN,
      true,
      SIGNING_SECRET,
    );
    const destId = await seedDestination(projectId, true);
    await seedRoute(projectId, sourceId, destId, true);

    const body = '{"hello":"mid-tx"}';
    const sig = sign(SIGNING_SECRET, body);

    await query(
      "ALTER TABLE event_payloads ADD CONSTRAINT tmp_test_fail CHECK (false)",
    );

    try {
      const res = await request(app)
        .post(`/in/${VALID_TOKEN}`)
        .set("Content-Type", "application/json")
        .set(SIGNATURE_HEADER, sig)
        .send(body);

      expect(res.status).toBe(500);

      const events = await query<{ n: number }>(
        "SELECT count(*)::int AS n FROM events",
      );
      const payloads = await query<{ n: number }>(
        "SELECT count(*)::int AS n FROM event_payloads",
      );
      const deliveries = await query<{ n: number }>(
        "SELECT count(*)::int AS n FROM deliveries",
      );
      expect(events.rows[0]?.n).toBe(0);
      expect(payloads.rows[0]?.n).toBe(0);
      expect(deliveries.rows[0]?.n).toBe(0);
    } finally {
      await query(
        "ALTER TABLE event_payloads DROP CONSTRAINT IF EXISTS tmp_test_fail",
      );
    }
  });
});
// Conformance

describe("POST /in/:ingestToken — step 13 conformance", () => {
  it("body with awkward whitespace is stored byte-for-byte", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    // Leading/trailing spaces, CRLF line endings, tab indent, extra
    // interior spaces, unusual spacing around punctuation. A JSON parser
    // + re-serializer would collapse all of this — byte-equality catches
    // that.
    const body = '  {\r\n\t"a":  1 ,\r\n   "b" :"value"   \r\n  }  ';
    const sig = sign(SIGNING_SECRET, body);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sig)
      .send(body);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });

    const row = await query<{ body: Buffer }>(
      "SELECT body FROM event_payloads WHERE event_id = $1",
      [res.body.eventId],
    );
    expect(Buffer.compare(row.rows[0]!.body, Buffer.from(body, "utf8"))).toBe(
      0,
    );
  });

  it("10 parallel identical requests → exactly 1 event", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const constraint = await query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_indexes
             WHERE tablename = 'events'
               AND indexname = 'events_source_id_dedupe_key_key'`,
    );
    expect(constraint.rows[0]?.count).toBe(1);

    const body = '{"parallel":true}';
    const sig = sign(SIGNING_SECRET, body);

    // 10 concurrent requests — pool.max=10 (from src/db/pool.ts), so all
    // 10 connect() calls fit simultaneously. One INSERT wins the race,
    // the other 9 block on the unique constraint, then see the conflict
    // and return duplicate. No deadlock — ON CONFLICT DO NOTHING
    // resolves when the winner commits.
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post(`/in/${VALID_TOKEN}`)
          .set("Content-Type", "application/json")
          .set(SIGNATURE_HEADER, sig)
          .send(body),
      ),
    );

    // All 200
    for (const r of responses) expect(r.status).toBe(200);

    expect(responses.filter((r) => r.body.status === "created")).toHaveLength(
      1,
    );
    expect(responses.filter((r) => r.body.status === "duplicate")).toHaveLength(
      9,
    );
    expect(new Set(responses.map((r) => r.body.eventId)).size).toBe(1);

    const events = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    const payloads = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM event_payloads",
    );
    expect(events.rows[0]?.n).toBe(1);
    expect(payloads.rows[0]?.n).toBe(1);
  }, 15_000);
});
//Paystack adapter

function signPaystack(secret: string, body: string, t: number): string {
  const sig = createHmac("sha512", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=whk_test:${sig}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

describe("POST /in/:ingestToken — step 14 Paystack adapter", () => {
  const PAYSTACK_BODY = JSON.stringify({
    event: "charge.success",
    data: { id: 1234567890, reference: "ref_abc123" },
  });

  it("valid Paystack-Signature → 200; provider_event_id stored; dedupe key uses the id prefix", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const t = nowSeconds();
    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", signPaystack(SIGNING_SECRET, PAYSTACK_BODY, t))
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });

    const row = await query<{
      provider_event_id: string | null;
      dedupe_key: string;
    }>("SELECT provider_event_id, dedupe_key FROM events WHERE id = $1", [
      res.body.eventId,
    ]);
    expect(row.rows[0]?.provider_event_id).toBe("1234567890");
    const expectedKey = createHash("sha256")
      .update("body:")
      .update(PAYSTACK_BODY, "utf8")
      .digest("hex");
    expect(row.rows[0]?.dedupe_key).toBe(expectedKey);
  });

  it("forged Paystack-Signature → 401 and zero rows", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const t = nowSeconds();
    const forged = `t=${t},v1=whk_test:${"0".repeat(128)}`;
    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", forged)
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(401);
    const count = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    expect(count.rows[0]?.n).toBe(0);
  });

  it("missing signature headers → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(401);
  });

  it("stale timestamp (now − 600) with otherwise valid signature → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const t = nowSeconds() - 600;
    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", signPaystack(SIGNING_SECRET, PAYSTACK_BODY, t))
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(401);
  });

  it("future timestamp (now + 600) → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const t = nowSeconds() + 600;
    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", signPaystack(SIGNING_SECRET, PAYSTACK_BODY, t))
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(401);
  });

  it("two v1 entries, second matches (rotation) → 200", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const t = nowSeconds();
    const good = createHmac("sha512", SIGNING_SECRET)
      .update(`${t}.${PAYSTACK_BODY}`)
      .digest("hex");
    const header = `t=${t},v1=whk_old:${"0".repeat(128)},v1=whk_new:${good}`;

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", header)
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });
  });

  it("legacy X-Paystack-Signature (new header absent) → 200", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const legacySig = createHmac("sha512", SIGNING_SECRET)
      .update(PAYSTACK_BODY)
      .digest("hex");

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("x-paystack-signature", legacySig)
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });
  });

  it("legacy X-Paystack-Signature invalid → 401", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("x-paystack-signature", "0".repeat(128))
      .send(PAYSTACK_BODY);

    expect(res.status).toBe(401);
  });

  it("invalid current header + valid legacy header → 401 (no downgrade)", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const t = nowSeconds();
    const legacySig = createHmac("sha512", SIGNING_SECRET)
      .update(PAYSTACK_BODY)
      .digest("hex");

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", `t=${t},v1=whk_test:${"0".repeat(128)}`)
      .set("x-paystack-signature", legacySig)
      .send(PAYSTACK_BODY);

    // Current header present but invalid → must NOT fall back to legacy.
    expect(res.status).toBe(401);
  });

  it("non-conforming data.id → provider_event_id NULL, ingest still 200", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const body =
      '{"event":"charge.success","data":{"id":"bad id with spaces!"}}';
    const t = nowSeconds();

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body, t))
      .send(body);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "created" });

    const row = await query<{ provider_event_id: string | null }>(
      "SELECT provider_event_id FROM events WHERE id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.provider_event_id).toBeNull();
  });

  it("falls back to data.reference when data.id is absent", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

    const body = '{"event":"charge.success","data":{"reference":"ref_only_1"}}';
    const t = nowSeconds();

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body, t))
      .send(body);

    expect(res.status).toBe(200);

    const row = await query<{ provider_event_id: string | null }>(
      "SELECT provider_event_id FROM events WHERE id = $1",
      [res.body.eventId],
    );
    expect(row.rows[0]?.provider_event_id).toBe("ref_only_1");
  });
});
it("same data.id, different event names → both created (Paystack id is not an event id)", async () => {
  await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

  const body1 = '{"event":"transfer.success","data":{"id":111,"amount":1}}';
  const body2 = '{"event":"transfer.reversed","data":{"id":111,"amount":1}}';
  const t = nowSeconds();

  const r1 = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body1, t))
    .send(body1);
  expect(r1.status).toBe(200);
  expect(r1.body.status).toBe("created");

  const r2 = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body2, t))
    .send(body2);
  expect(r2.status).toBe(200);
  expect(r2.body.status).toBe("created"); // ← was "duplicate" before the fix
  expect(r1.body.eventId).not.toBe(r2.body.eventId);

  const events = await query<{ n: number }>(
    "SELECT count(*)::int AS n FROM events",
  );
  expect(events.rows[0]?.n).toBe(2);
});

it("same body twice (retry) → duplicate", async () => {
  await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

  const body = '{"event":"transfer.success","data":{"id":111,"amount":1}}';
  const t = nowSeconds();

  const r1 = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body, t))
    .send(body);
  expect(r1.body.status).toBe("created");

  const r2 = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body, t))
    .send(body);
  expect(r2.body).toEqual({ status: "duplicate", eventId: r1.body.eventId });

  const events = await query<{ n: number }>(
    "SELECT count(*)::int AS n FROM events",
  );
  expect(events.rows[0]?.n).toBe(1);
});

it("object-valued data.id → provider_event_id NULL, ingest still 200", async () => {
  await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

  const body = '{"event":"transfer.success","data":{"id":{},"amount":1}}';
  const t = nowSeconds();

  const res = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body, t))
    .send(body);

  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ status: "created" });

  const row = await query<{ provider_event_id: string | null }>(
    "SELECT provider_event_id FROM events WHERE id = $1",
    [res.body.eventId],
  );
  expect(row.rows[0]?.provider_event_id).toBeNull();
});

it("two distinct events with object data.id and different event names → 2 events, no collision", async () => {
  await seedSource(VALID_TOKEN, true, SIGNING_SECRET, "paystack");

  const body1 = '{"event":"transfer.success","data":{"id":{},"amount":1}}';
  const body2 = '{"event":"transfer.reversed","data":{"id":{},"amount":1}}';
  const t = nowSeconds();

  const r1 = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body1, t))
    .send(body1);
  const r2 = await request(app)
    .post(`/in/${VALID_TOKEN}`)
    .set("Content-Type", "application/json")
    .set("Paystack-Signature", signPaystack(SIGNING_SECRET, body2, t))
    .send(body2);

  expect(r1.body.status).toBe("created");
  expect(r2.body.status).toBe("created");
  expect(r1.body.eventId).not.toBe(r2.body.eventId);
});
