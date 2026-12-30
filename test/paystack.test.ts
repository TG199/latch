import { describe, it, expect } from "@jest/globals";
import { createHmac } from "node:crypto";

import {
  extractPaystackEventId,
  verifyPaystackSignature,
} from "../src/crypto/paystack.js";

const SECRET = "whsec_test_dummy_secret_value";
const BODY = Buffer.from('{"event":"charge.success","data":{"id":123}}');
const NOW = 1_800_000_000;

function sig(t: number, body: Buffer = BODY, secret: string = SECRET): string {
  return createHmac("sha512", secret)
    .update(`${t}.`)
    .update(body)
    .digest("hex");
}

function header(t: number, ...v1s: string[]): string {
  return [`t=${t}`, ...v1s.map((v) => `v1=${v}`)].join(",");
}

describe("verifyPaystackSignature", () => {
  it("accepts a valid signature at t=now", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, `whk_test:${sig(NOW)}`),
        NOW,
      ),
    ).toBe(true);
  });

  it("accepts within the 300s window on either side", () => {
    const t = NOW - 299;
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(t, `whk_test:${sig(t)}`),
        NOW,
      ),
    ).toBe(true);
    const t2 = NOW + 299;
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(t2, `whk_test:${sig(t2)}`),
        NOW,
      ),
    ).toBe(true);
  });

  it("rejects a stale timestamp (now − 301)", () => {
    const t = NOW - 301;
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(t, `whk_test:${sig(t)}`),
        NOW,
      ),
    ).toBe(false);
  });

  it("rejects a future timestamp (now + 301)", () => {
    const t = NOW + 301;
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(t, `whk_test:${sig(t)}`),
        NOW,
      ),
    ).toBe(false);
  });

  it("rejects a tampered body", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        Buffer.from('{"event":"charge.success","data":{"id":124}}'),
        header(NOW, `whk_test:${sig(NOW)}`),
        NOW,
      ),
    ).toBe(false);
  });

  it("rejects a wrong secret", () => {
    expect(
      verifyPaystackSignature(
        "whsec_other",
        BODY,
        header(NOW, `whk_test:${sig(NOW)}`),
        NOW,
      ),
    ).toBe(false);
  });

  it("rejects a signature computed for a different t", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, `whk_test:${sig(NOW - 1)}`),
        NOW,
      ),
    ).toBe(false);
  });

  it("accepts when the second of two v1 entries matches (rotation)", () => {
    const bad = "0".repeat(128);
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, `whk_old:${bad}`, `whk_new:${sig(NOW)}`),
        NOW,
      ),
    ).toBe(true);
  });

  it("ignores unknown fields in the header", () => {
    const h = `t=${NOW},v1=whk_test:${sig(NOW)},v0=whatever,extra=1`;
    expect(verifyPaystackSignature(SECRET, BODY, h, NOW)).toBe(true);
  });

  it("ignores the key-id value (kid is not key material)", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, `whk_anything:${sig(NOW)}`),
        NOW,
      ),
    ).toBe(true);
  });

  it("accepts uppercase hex", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, `whk_test:${sig(NOW).toUpperCase()}`),
        NOW,
      ),
    ).toBe(true);
  });

  it("rejects when t is missing", () => {
    expect(
      verifyPaystackSignature(SECRET, BODY, `v1=whk_test:${sig(NOW)}`, NOW),
    ).toBe(false);
  });

  it("rejects when v1 is missing", () => {
    expect(verifyPaystackSignature(SECRET, BODY, `t=${NOW}`, NOW)).toBe(false);
  });

  it("rejects a non-numeric t", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        `t=abc,v1=whk_test:${sig(NOW)}`,
        NOW,
      ),
    ).toBe(false);
  });

  it("rejects a duplicate t field", () => {
    const h = `t=${NOW},t=${NOW},v1=whk_test:${sig(NOW)}`;
    expect(verifyPaystackSignature(SECRET, BODY, h, NOW)).toBe(false);
  });

  it("skips a malformed v1 without a colon", () => {
    expect(
      verifyPaystackSignature(SECRET, BODY, `t=${NOW},v1=nocolon`, NOW),
    ).toBe(false);
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        `t=${NOW},v1=nocolon,v1=whk_test:${sig(NOW)}`,
        NOW,
      ),
    ).toBe(true);
  });

  it("rejects a v1 hex of the wrong length", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, "whk_test:deadbeef"),
        NOW,
      ),
    ).toBe(false);
  });

  it("rejects non-hex v1 value", () => {
    expect(
      verifyPaystackSignature(
        SECRET,
        BODY,
        header(NOW, `whk_test:${"z".repeat(128)}`),
        NOW,
      ),
    ).toBe(false);
  });

  it("uses the current time by default when now is omitted", () => {
    const t = Math.floor(Date.now() / 1000);
    expect(
      verifyPaystackSignature(SECRET, BODY, header(t, `whk_test:${sig(t)}`)),
    ).toBe(true);
  });
});

describe("extractPaystackEventId", () => {
  it("reads data.id (numeric)", () => {
    const b = Buffer.from(
      '{"event":"charge.success","data":{"id":1234567890}}',
    );
    expect(extractPaystackEventId(b)).toBe("1234567890");
  });
  it("reads null for an object data.id (no [object Object])", () => {
    expect(
      extractPaystackEventId(Buffer.from('{"data":{"id":{}}}')),
    ).toBeNull();
  });
  it("falls back to data.reference when data.id is an object", () => {
    expect(
      extractPaystackEventId(
        Buffer.from('{"data":{"id":{},"reference":"ref_1"}}'),
      ),
    ).toBe("ref_1");
  });
  it("returns null for an array data.id", () => {
    expect(
      extractPaystackEventId(Buffer.from('{"data":{"id":[1,2]}}')),
    ).toBeNull();
  });
  it("returns null for a boolean data.id", () => {
    expect(
      extractPaystackEventId(Buffer.from('{"data":{"id":true}}')),
    ).toBeNull();
  });

  it("reads data.id (string)", () => {
    const b = Buffer.from('{"data":{"id":"evt_abc"}}');
    expect(extractPaystackEventId(b)).toBe("evt_abc");
  });

  it("falls back to data.reference when id is absent", () => {
    const b = Buffer.from('{"data":{"reference":"ref_only_1"}}');
    expect(extractPaystackEventId(b)).toBe("ref_only_1");
  });

  it("prefers data.id over data.reference", () => {
    const b = Buffer.from('{"data":{"id":111,"reference":"ref_1"}}');
    expect(extractPaystackEventId(b)).toBe("111");
  });

  it("returns '0' for numeric zero", () => {
    const b = Buffer.from('{"data":{"id":0}}');
    expect(extractPaystackEventId(b)).toBe("0");
  });

  it("returns null when neither field exists", () => {
    expect(extractPaystackEventId(Buffer.from('{"data":{}}'))).toBeNull();
    expect(extractPaystackEventId(Buffer.from('{"event":"x"}'))).toBeNull();
  });

  it("returns null for an empty-string reference", () => {
    expect(
      extractPaystackEventId(Buffer.from('{"data":{"reference":""}}')),
    ).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    expect(extractPaystackEventId(Buffer.from("not json"))).toBeNull();
  });

  it("returns null for non-object JSON", () => {
    expect(extractPaystackEventId(Buffer.from('"just a string"'))).toBeNull();
    expect(extractPaystackEventId(Buffer.from("null"))).toBeNull();
  });
});
