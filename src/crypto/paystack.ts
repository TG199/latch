import { createHmac, timingSafeEqual } from "node:crypto";

const PAYSTACK_TOLERANCE_SECONDS = 300;
const HEX128_RE = /^[0-9a-f]{128}$/i;
const TIMESTAMP_RE = /^[0-9]+$/;

interface ParsedV1 {
  kid: string;
  hex: string;
}

interface ParsedHeader {
  t: number;
  entries: ParsedV1[];
}

function parsePaystackHeader(headerValue: string): ParsedHeader | null {
  let t: number | null = null;
  const entries: ParsedV1[] = [];

  for (const part of headerValue.split(",")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();

    if (key === "t") {
      if (t !== null || !TIMESTAMP_RE.test(value)) return null;
      t = Number(value);
    } else if (key === "v1") {
      const colonIndex = value.indexOf(":");
      if (colonIndex === -1) continue;
      entries.push({
        kid: value.slice(0, colonIndex),
        hex: value.slice(colonIndex + 1),
      });
    }
  }

  if (t === null || entries.length === 0) return null;
  return { t, entries };
}

/**
 * Verify the current `Paystack-Signature` header (t=<ts>,v1=<kid>:<hex>,…).
 * Per Paystack's docs: HMAC-SHA512, lowercase hex (128 chars), signed content
 * is "<t>." followed by the raw body bytes, key is the whole signing secret
 * including any "whsec_" prefix, reject when |now − t| > 300s. Multiple v1
 * entries exist during secret rotation — any match passes.
 **/

export function verifyPaystackSignature(
  secret: string,
  body: Buffer,
  headerValue: string,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  const parsed = parsePaystackHeader(headerValue);
  if (parsed === null) return false;

  if (Math.abs(now - parsed.t) > PAYSTACK_TOLERANCE_SECONDS) return false;

  const expected = createHmac("sha512", secret)
    .update(`${parsed.t}.`)
    .update(body)
    .digest();

  for (const entry of parsed.entries) {
    if (!HEX128_RE.test(entry.hex)) continue;
    const provided = Buffer.from(entry.hex, "hex");
    if (
      provided.length === expected.length &&
      timingSafeEqual(expected, provided)
    ) {
      return true;
    }
  }
  return false;
}

function asExtractableString(value: unknown): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Extract the provider event id from a Paystack webhook body — for tracing
 * and the events.provider_event_id column, NOT for dedupe.
 *
 * Accepts only strings and numbers: an object would stringify to
 * "[object Object]" and store garbage, and would collide as a dedupe
 * identity (see providers.ts). Empty string / non-finite number → null.
 * data.id first, data.reference as fallback.
 */
export function extractPaystackEventId(body: Buffer): string | null {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const data = (parsed as { data?: unknown }).data;
    if (typeof data !== "object" || data === null) return null;
    const { id, reference } = data as { id?: unknown; reference?: unknown };
    return asExtractableString(id) ?? asExtractableString(reference);
  } catch {
    return null;
  }
}
