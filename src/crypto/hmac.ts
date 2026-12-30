import { createHmac, timingSafeEqual } from "node:crypto";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const SHA512_HEX_RE = /^[0-9a-f]{128}$/i;

/**
 * Verify a hex-encoded HMAC-SHA256 or HMAC-SHA512 signature over `body`.
 * Returns true iff the signature matches. Never throws.
 */
export function verifyHmacHex(
  algorithm: "sha256" | "sha512",
  secret: string,
  body: Buffer,
  signatureHex: string,
  signaturePattern: RegExp,
): boolean {
  if (!signaturePattern.test(signatureHex)) return false;

  const provided = Buffer.from(signatureHex, "hex");
  const expected = createHmac(algorithm, secret).update(body).digest();

  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

export function verifyHmacSha256Hex(
  secret: string,
  body: Buffer,
  signatureHex: string,
): boolean {
  return verifyHmacHex("sha256", secret, body, signatureHex, SHA256_HEX_RE);
}

export function verifyHmacSha512Hex(
  secret: string,
  body: Buffer,
  signatureHex: string,
): boolean {
  return verifyHmacHex("sha512", secret, body, signatureHex, SHA512_HEX_RE);
}
