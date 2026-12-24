import { createHmac, timingSafeEqual } from "node:crypto";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * Verify a hex-encoded HMAC-SHA256 signature over `body` using `secret`.
 * Returns true iff the signature matches. Never throws.
 *
 * timingSafeEqual throws if the buffers differ in length, so the length check
 * happens first. Length is not secret — sha256 = 32 bytes = 64 hex chars, and
 * the expected signature is always that length — so an early return on
 * mismatch leaks nothing exploitable.
 */
export function verifyHmacSha256Hex(
  secret: string,
  body: Buffer,
  signatureHex: string,
): boolean {
  if (!SHA256_HEX_RE.test(signatureHex)) return false;

  const provided = Buffer.from(signatureHex, "hex");
  const expected = createHmac("sha256", secret).update(body).digest();

  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}
