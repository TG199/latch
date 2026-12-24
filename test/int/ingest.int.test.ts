import { describe, it, expect, beforeAll, beforeEach } from "@jest/globals";
import request from "supertest";
import type { Express } from "express";
import { randomUUID } from "node:crypto";

import { createApp } from "../../src/app.js";
import { config } from "../../src/config/env.js";
import { createSecrets } from "../../src/crypto/bootstrap.js";
import { query } from "../../src/db/pool.js";
import { resetDatabase } from "./helper.js";

let app: Express;

const VALID_TOKEN = "AAAAAAAAAAAAAAAAAAAAAA";
const INACTIVE_TOKEN = "BBBBBBBBBBBBBBBBBBBBBB";
const UNKNOWN_TOKEN = "CCCCCCCCCCCCCCCCCCCCCC";


async function seedSource(token: string, isActive: boolean): Promise<void> {
    const projectId = randomUUID();
    const sourceId = randomUUID();
    await query(`INSERT INTO projects (id, name) VALUES ($1, $2)`, [
        projectId,
        "test-project",
    ]);
    await query(
        `INSERT INTO sources (id, project_id, name, ingest_token, is_active)
         VALUES ($1, $2, $3, $4, $5)`,
        [sourceId, projectId, "test-source", token, isActive],
    );
}

beforeAll(async () => {
    const secrets = await createSecrets(config);
    app = createApp({
        checks: { database: async () => true },
        trustProxy: 0,
        secrets,
    });
});

beforeEach(async () => {
    await resetDatabase();
});

describe("POST /in/:ingestToken", () => {
    it("valid token, small body → 200 with bytes count", async () => {
        await seedSource(VALID_TOKEN, true);

        const res = await request(app)
            .post(`/in/${VALID_TOKEN}`)
            .set("Content-Type", "application/json")
            .send(Buffer.from('{"a":1}'));

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ received: true, bytes: 49 });
    });

    it("valid token, no body → 200 with bytes: 0 (missing body is empty buffer)", async () => {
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

    it("does not write to events", async () => {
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
