const INFRA_PG_CODES = new Set<string>([
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
  "08001", // sqlclient_unable_to_establish_sqlconnection
  "08004", // sqlserver_rejected_establishment_of_sqlconnection
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "53300", // too_many_connections
]);

const INFRA_NETWORK_CODES = new Set<string>([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
]);

/**
 * True iff the error means "the database is not reachable / not accepting
 * work" — 503 territory. False for programming errors and data errors
 * (constraint violations, syntax, wrong column) — 500 territory.
 *
 * The boundary: "DB unreachable" → 503; "DB reached and rejected us" → 500.
 * A constraint violation stays 500 — we wrote the INSERT wrong, that's a bug.
 *
 * Safe for non-Error throws (null, string, number) — returns false rather
 * than crashing with a TypeError of its own.
 */
export function isDbInfraError(err: unknown): boolean {
  if (err === null || err === undefined) return false;
  if (typeof err !== "object") return false;

  const { code, message } = err as { code?: unknown; message?: unknown };

  if (typeof code === "string") {
    if (INFRA_PG_CODES.has(code)) return true;
    if (INFRA_NETWORK_CODES.has(code)) return true;
  }

  if (
    typeof message === "string" &&
    message.includes("timeout exceeded when trying to connect")
  ) {
    return true;
  }

  return false;
}
