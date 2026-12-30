import { describe, it, expect } from "@jest/globals";
import { createHmac } from "node:crypto";

import { verifyHmacSha512Hex } from "../src/crypto/hmac.js";

const SECRET = "test-secret";
const BODY = Buffer.from('{"a":1}');

describe("verifyHmacSha512Hex", () => {
  const good = createHmac("sha512", SECRET).update(BODY).digest("hex");

  it("accepts a valid SHA-512 hex digest", () => {
    expect(verifyHmacSha512Hex(SECRET, BODY, good)).toBe(true);
  });

  it("accepts uppercase hex", () => {
    expect(verifyHmacSha512Hex(SECRET, BODY, good.toUpperCase())).toBe(true);
  });

  it("rejects a tampered body", () => {
    expect(verifyHmacSha512Hex(SECRET, Buffer.from('{"a":2}'), good)).toBe(
      false,
    );
  });

  it("rejects a wrong secret", () => {
    expect(verifyHmacSha512Hex("other", BODY, good)).toBe(false);
  });

  it("rejects a SHA-256-length digest (64 hex chars)", () => {
    expect(verifyHmacSha512Hex(SECRET, BODY, good.slice(0, 64))).toBe(false);
  });

  it("rejects non-hex", () => {
    expect(verifyHmacSha512Hex(SECRET, BODY, "zz".repeat(64))).toBe(false);
  });

  it("rejects empty string", () => {
    expect(verifyHmacSha512Hex(SECRET, BODY, "")).toBe(false);
  });
});
