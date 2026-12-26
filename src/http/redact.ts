import type { IncomingHttpHeaders } from "node:http";

export const REDACTED_MARKER = "[REDACTED]";

const SENSITIVE_HEADERS = new Set([
    "authorization",
    "cookie",
    "proxy-authorization"
]);

/**
* Copy the incoming headers object, replacing values of sensitive header
* names with [REDACTED]. Case-insensitive match (HTTP header names are not
* case-sensitive), original key casing preserved in the output.
*
* Non-mutating: the caller's object is untouched. Array values (multi-value
* headers) collapse to the single marker string.
*/
export function redactHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
    const out: IncomingHttpHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
        if (SENSITIVE_HEADERS.has(key.toLowerCase())) {
            out[key] = REDACTED_MARKER;
        } else {
            out[key] = value;
        }
    }
    return out;
}
