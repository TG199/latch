import { logger } from "../logger.js";

export const PROVIDER_EVENT_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * Sanitize a provider-supplied event id against the events.provider_event_id
 * shape constraint. Returns the value unchanged when it matches (or when
 * null); returns null and logs a warning when it does not.
 *
 * The offending value is NEVER logged — the whole point of rejecting a
 * non-matching value is that it may carry injection-shaped text. Only
 * `{ sourceId, length }` reaches the log line; the raw text stays out.
 *
 * Ingest never fails over a malformed id — the CHECK is on the stored text,
 * and a provider-side format change should degrade traceability (NULL
 * provider_event_id), not availability.
 */
export function sanitizeProviderEventId(
  sourceId: string,
  raw: string | null,
): string | null {
  if (raw === null) return null;
  if (PROVIDER_EVENT_ID_RE.test(raw)) return raw;

  logger.warn("provider_event_id rejected by schema constraint", {
    sourceId,
    length: raw.length,
  });
  return null;
}
