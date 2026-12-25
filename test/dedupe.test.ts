import { describe, it, expect } from "@jest/globals";

import { computeDedupeKey } from "../src/crypto/dedupe.js";

const HEX64 = /^[0-9a-f]{64}$/;
const empty = Buffer.alloc(0);

describe("computeDedupeKey", () => {
  it("determinism — same input yields the same key", () => {
    const a = computeDedupeKey({ providerEventId: "evt_123", body: empty });
    const b = computeDedupeKey({ providerEventId: "evt_123", body: empty });
    expect(a).toBe(b);
  });

  it("collision across prefixes — id 'abc' vs body 'abc' produce different keys", () => {
    const fromId = computeDedupeKey({
      providerEventId: "abc",
      body: empty,
    });
    const fromBody = computeDedupeKey({
      providerEventId: null,
      body: Buffer.from("abc"),
    });
    expect(fromId).not.toBe(fromBody);
  });

  it("output shape — 64-char lowercase hex", () => {
    const key = computeDedupeKey({
      providerEventId: null,
      body: Buffer.from("hello"),
    });
    expect(key).toMatch(HEX64);
  });

  it("empty body, no id — still a valid key", () => {
    const key = computeDedupeKey({ providerEventId: null, body: empty });
    expect(key).toMatch(HEX64);
  });

  it("empty string id is treated as absent — same key as null", () => {
    const withEmpty = computeDedupeKey({
      providerEventId: "",
      body: Buffer.from("abc"),
    });
    const withNull = computeDedupeKey({
      providerEventId: null,
      body: Buffer.from("abc"),
    });
    expect(withEmpty).toBe(withNull);
  });

  it("id content starting with 'id:' does not collide with the bare id", () => {
    const explicit = computeDedupeKey({
      providerEventId: "id:abc",
      body: empty,
    });
    const bare = computeDedupeKey({
      providerEventId: "abc",
      body: empty,
    });
    expect(explicit).not.toBe(bare);
  });

  it("id 'body:abc' does not collide with body 'abc'", () => {
    const idBodyPrefix = computeDedupeKey({
      providerEventId: "body:abc",
      body: empty,
    });
    const bodyPlain = computeDedupeKey({
      providerEventId: null,
      body: Buffer.from("abc"),
    });
    expect(idBodyPrefix).not.toBe(bodyPlain);
  });

  it("raw bytes — distinct binary bodies produce distinct keys", () => {
    const a = computeDedupeKey({
      providerEventId: null,
      body: Buffer.from([0xff]),
    });
    const b = computeDedupeKey({
      providerEventId: null,
      body: Buffer.from([0xfe]),
    });
    expect(a).not.toBe(b);
  });

  it("unicode id — UTF-8 encoding, no crash", () => {
    const key = computeDedupeKey({
      providerEventId: "héllo",
      body: empty,
    });
    expect(key).toMatch(HEX64);
  });

  it("large body — completes and yields a valid key", () => {
    const key = computeDedupeKey({
      providerEventId: null,
      body: Buffer.alloc(1_000_000, 0x61),
    });
    expect(key).toMatch(HEX64);
  });
});
