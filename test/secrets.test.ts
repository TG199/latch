import { describe, it, expect, jest } from "@jest/globals";
import { CryptoError } from "../src/http/errors.js";
import {
  generateKey,
  encrypt,
  decrypt,
  type KeyHandle,
} from "../src/crypto/secrets.js";

// Layout constants mirrored here on purpose: if these drift from the module,
// the tamper test will fail loudly (in the wrong place) instead of silently
// testing the wrong region.
const HEADER_LENGTH = 1;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const MIN_LENGTH = HEADER_LENGTH + NONCE_LENGTH + TAG_LENGTH; // 29

const tamperAt = (
  buf: Uint8Array<ArrayBuffer>,
  i: number,
): Uint8Array<ArrayBuffer> => {
  const copy = buf.slice();
  copy[i] = copy[i]! ^ 0x01;
  return copy;
};

// Jest's expect() takes no message arg — this helper gives the loop a
// per-iteration failure label instead.
async function expectRejectsCryptoError(
  fn: () => Promise<unknown>,
  label: string,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  if (caught === undefined) {
    throw new Error(`${label}: did not reject`);
  }
  if (!(caught instanceof CryptoError)) {
    const name = (caught as Error)?.name ?? typeof caught;
    throw new Error(`${label}: rejected with ${name}, expected CryptoError`);
  }
}

// --- 1. round trip -------------------------------------------------------

describe("round trip", () => {
  it.each([
    { label: "empty string", input: "" },
    { label: "ascii", input: "hello, world" },
    { label: "latin-1", input: "héllo wörld" },
    { label: "cjk", input: "你好世界" },
    { label: "emoji", input: "🎉🚀" },
    { label: "control chars", input: "\u0000\u0001\u001f" },
    { label: "mixed", input: "αβγ 你好 🎉 \u0000" },
  ])("encrypt → decrypt returns $label", async ({ input }) => {
    const key = await generateKey();
    const stored = await encrypt(input, key);
    expect(await decrypt(stored, key)).toBe(input);
  });

  it("uses a fresh nonce on each call", async () => {
    const key = await generateKey();
    const a = await encrypt("same plaintext", key);
    const b = await encrypt("same plaintext", key);
    const nonceA = a.slice(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
    const nonceB = b.slice(HEADER_LENGTH, HEADER_LENGTH + NONCE_LENGTH);
    expect(nonceA).not.toEqual(nonceB);
  });
});

// --- 2. tamper detection -------------------------------------------------

describe("tamper detection", () => {
  it("rejects a single-bit flip at every byte in nonce ‖ ciphertext ‖ tag", async () => {
    const key = await generateKey();
    const stored = await encrypt("hi", key);

    const nonceStart = HEADER_LENGTH;
    const nonceEnd = nonceStart + NONCE_LENGTH;
    const tagStart = stored.length - TAG_LENGTH;

    for (let i = nonceStart; i < stored.length; i++) {
      const region =
        i < nonceEnd ? "nonce" : i < tagStart ? "ciphertext" : "tag";
      const tampered = tamperAt(stored, i);
      await expectRejectsCryptoError(
        () => decrypt(tampered, key),
        `${region} byte ${i}`,
      );
    }
  });

  it("rejects a tampered version byte (caught by version guard, not tag)", async () => {
    const key = await generateKey();
    const stored = await encrypt("hi", key);
    expect(stored[0]).toBe(1);

    const tampered = tamperAt(stored, 0);
    expect(tampered[0]).not.toBe(1);

    await expect(decrypt(tampered, key)).rejects.toBeInstanceOf(CryptoError);
  });

  it("rejects truncated and empty buffers", async () => {
    const key = await generateKey();
    const stored = await encrypt("hi", key);

    await expect(
      decrypt(stored.slice(0, stored.length - 1), key),
    ).rejects.toBeInstanceOf(CryptoError);
    await expect(decrypt(new Uint8Array(0), key)).rejects.toBeInstanceOf(
      CryptoError,
    );
    await expect(
      decrypt(new Uint8Array(MIN_LENGTH - 1), key),
    ).rejects.toBeInstanceOf(CryptoError);
  });
});

// --- 3. wrong key --------------------------------------------------------

describe("wrong key", () => {
  it("rejects a handle from a different generateKey() call", async () => {
    const keyA = await generateKey();
    const keyB = await generateKey();
    const stored = await encrypt("secret", keyA);
    await expect(decrypt(stored, keyB)).rejects.toBeInstanceOf(CryptoError);
  });

  it("rejects a forged handle", async () => {
    const key = await generateKey();
    const stored = await encrypt("secret", key);
    const forged = {} as KeyHandle;
    await expect(decrypt(stored, forged)).rejects.toBeInstanceOf(CryptoError);
  });
});

// --- 4. meta: the tamper test is non-vacuous -----------------------------

describe("mutation: tag verification is what catches tampering", () => {
  it("tamper is rejected only because GCM verifies the tag", async () => {
    const key = await generateKey();
    const stored = await encrypt("hello", key);
    const tampered = tamperAt(stored, stored.length - 1); // flip last tag byte

    // Sanity: with real GCM, tampering is rejected.
    await expect(decrypt(tampered, key)).rejects.toBeInstanceOf(CryptoError);

    // Simulate "tag verification disabled": subtle.decrypt returns a fixed
    // plaintext regardless of the input's tag. With the tag check off, the
    // tampered buffer would *succeed*, so the tamper test above would FAIL
    // to detect tampering under this stub. That's the point: the rejection
    // comes from the tag check, not from a vacuous guard.
    const stub = jest
      .spyOn(crypto.subtle, "decrypt")
      .mockResolvedValue(new TextEncoder().encode("hello").buffer);

    try {
      await expect(decrypt(tampered, key)).resolves.toBe("hello");
    } finally {
      stub.mockRestore();
    }
  });
});
