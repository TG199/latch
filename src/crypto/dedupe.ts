import { createHash } from "node:crypto";

/**
 * Compute the dedupe key for an inbound webhook request.
 *
 * Two prefixes — `"id:"` and `"body:"` — domain-separate the two input
 * sources. Without them, `providerEventId = "abc"` and `body = "abc"`
 * would hash to the same value and collide as duplicates.
 *
 * The body branch hashes the Buffer's raw bytes via `.update(buffer)` —
 * NOT `.toString("utf8")`. Decoding substitutes U+FFFD for invalid UTF-8,
 * collapsing distinct binary bodies to the same key.
 *
 * `providerEventId` empty string is treated as absent (falls back to body
 * prefix). No provider sends an empty-string id; treating it as "no id"
 * matches null/undefined semantics without callers needing to normalize.
 *
 * Return: lowercase 64-char hex — matches the schema CHECK
 * `dedupe_key ~ '^[0-9a-f]{64}$'` on events.
 */

export function computeDedupeKey(input: {
  providerEventId: string | null;
  body: Buffer;
}): string {
  if (input.providerEventId) {
    return createHash("sha256")
      .update("id:", "utf8")
      .update(input.providerEventId, "utf8")
      .digest("hex");
  }
  return createHash("sha256")
    .update("body:", "utf8")
    .update(input.body)
    .digest("hex");
}
