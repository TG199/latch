import { describe, expect, it } from "@jest/globals";
import request from "supertest";

import { createApp } from "../src/app.js";

const appWith = (database: () => Promise<boolean>) =>
  createApp({ checks: { database }, trustProxy: 0 });

describe("GET /health/live", () => {
  it("returns 200 without touching any dependency", async () => {
    const res = await request(appWith(async () => false)).get("/health/live");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });
});

describe("GET /health/ready", () => {
  it("returns 200 when the database is up", async () => {
    const res = await request(appWith(async () => true)).get("/health/ready");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "ready",
      checks: { database: "up" },
    });
  });

  it("returns 503 when the database check fails", async () => {
    const res = await request(appWith(async () => false)).get("/health/ready");

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      status: "not_ready",
      checks: { database: "down" },
    });
  });

  it("returns 503 when the database check throws", async () => {
    const app = appWith(async () => {
      throw new Error("connection refused");
    });
    const res = await request(app).get("/health/ready");

    expect(res.status).toBe(503);
    expect(res.body.checks.database).toBe("down");
  });
});

describe("error handling", () => {
  it("returns the JSON error body for unknown routes", async () => {
    const res = await request(appWith(async () => true)).get("/nope");

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("does not advertise the framework", async () => {
    const res = await request(appWith(async () => true)).get("/health/live");

    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});
