import { describe, it, expect, beforeAll, beforeEach } from "@jest/globals";
import request from "supertest";
import type { Express } from "express";
import { createHmac, randomUUID } from "node:crypto";

import { createApp } from "../../src/app.js";
import { config } from "../../src/config/env.js";
import { createSecrets } from "../../src/crypto/bootstrap.js";
import type { Secrets } from "../../src/crypto/bootstrap.js";
import { checkDatabase } from "../../src/db/health.js";
import { query } from "../../src/db/pool.js";
import { resetDatabase } from "./helper.js";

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
): Promise<void> {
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
  it("valid token, small body → 200 with bytes count", async () => {
    await seedSource(VALID_TOKEN, true);

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .send('{"a":1}');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, bytes: 7 });
  });

  it("valid token, no body → 200 with bytes: 0", async () => {
    await seedSource(VALID_TOKEN, true);

    const res = await request(app).post(`/in/${VALID_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, bytes: 0 });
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

  it("valid 200 path does not write to events", async () => {
    await seedSource(VALID_TOKEN, true);

    await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .send(Buffer.from('{"a":1}'));

    const count = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM events",
    );
    expect(count.rows[0]?.n).toBe(0);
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
    expect(res.body).toEqual({ received: true, bytes: body.length });
  });

  it("correctly signed request with empty body → 200", async () => {
    await seedSource(VALID_TOKEN, true, SIGNING_SECRET);

    const sig = sign(SIGNING_SECRET, Buffer.alloc(0));

    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set(SIGNATURE_HEADER, sig);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, bytes: 0 });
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

    // 8 hex chars = 4 bytes — not 64 hex = 32 bytes.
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

    // Signature computed over {"a":1} (no space).
    const sigOverCompact = sign(SIGNING_SECRET, Buffer.from('{"a":1}'));

    // Body sent has a space — different raw bytes.
    const res = await request(app)
      .post(`/in/${VALID_TOKEN}`)
      .set("Content-Type", "application/json")
      .set(SIGNATURE_HEADER, sigOverCompact)
      .send(Buffer.from('{"a": 1}'));

    // If the handler hashed JSON.stringify(JSON.parse(body)) instead of
    // the raw bytes, both forms would normalize to the same string and
    // the signature would match. Raw bytes → 401.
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

    // Stripe HMAC (base64, timestamped) is not implemented yet. Fail
    // closed rather than silently accept an unverified request.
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
