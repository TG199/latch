# Decision log

Short entries, newest at the bottom. Each one says what was decided, why, and
how expensive it would be to reverse. Add an entry whenever the code departs
from the plan.

## 2026-12-04: Positioning

**Decision.** Latch is inbound webhook reliability with a debugging focus:
durable storage, retries, replay, a delivery log, and a safe interface for AI
tools to inspect delivery history. No agentic handlers or schema-drift patching
in v1.

**Why.** Generic delivery is already well covered. Debuggability and safe
payload handling are the underserved parts, and the delivery log needed for
reliability is the same data the debugging interface reads.

**Reversal cost.** Low. The core (ingest, worker, retries, reconciler) is the
same under either positioning.

## 2026-12-04: Payload isolation model

**Decision.** Payload bodies live in their own table, separate from event
metadata. Only the delivery worker and one explicit payload endpoint may read
bodies. Logs never contain bodies. The MCP server returns metadata by default
and returns a body only through one size-capped tool that wraps it in an
envelope marking it as untrusted third-party data.

**Why.** Keeps bodies out of list queries, logs and tool output by default, and
lets retention purge bodies independently of metadata. This reduces accidental
exposure. It does not make prompt injection impossible.

**Reversal cost.** High. It shapes the schema and every read path.

## 2026-12-04: Signing format

**Decision.** Forwarded requests follow the Standard Webhooks headers
(`webhook-id`, `webhook-timestamp`, `webhook-signature`). The id is the event
id and stays the same across retries.

**Why.** An existing standard means receivers can use existing verification
libraries.

**Reversal cost.** High once any receiver depends on it.

## 2026-12-04: Tenancy

**Decision.** Single tenant in v1, but every table carries `project_id`.

**Why.** Adding a tenant column to populated tables later is painful. Carrying
the column costs almost nothing now.

**Reversal cost.** Low if the column exists, high if it does not.

## 2026-12-04: MCP server

**Decision.** Local stdio transport, read-only, talking to the management API
with an API key.

**Why.** A remote server needs its own authentication design, which is an
expensive decision to make early.

**Reversal cost.** Medium. The tool contract is what clients depend on.

## 2026-12-04: Source of truth and readiness

**Decision.** Postgres is the source of truth and Redis is only a scheduler.
`/health/ready` depends on Postgres only. Redis becomes part of readiness for
the worker process in stage 3.

**Why.** Ingest returns 200 once the event is committed to Postgres, even if
Redis is down. The reconciler enqueues anything missed.

**Reversal cost.** High. It is the core durability promise.

## 2026-12-04: Stack choices

**Decision.** Express, Jest, oxlint, and hand-written env validation and
logger. Zod is planned for request body validation from stage 2.

**Why.** Chosen for learning value and familiarity. The logger sits behind a
small `error/warn/info/debug` interface so it can be swapped for pino later.

**Reversal cost.** Low. None of these touch the data model.

## 2026-12-04: Migrations

**Decision.** Numbered, forward-only SQL files in `migrations/`, applied in
order inside one transaction per file, recorded in `schema_migrations`, with a
Postgres advisory lock so two runners cannot overlap.

**Why.** Re-running one schema string cannot express changes to existing
tables.

**Reversal cost.** Low.

## 2026-12-07: Untrusted-side tables

**Decision.** Anything controlled by an outsider lives in its own table:
`event_payloads` (body, headers, content type) and `attempt_responses` (text
returned by customer servers). Metadata tables hold no sender-chosen text. Each
untrusted table is read by exactly one repository module.

**Why.** Makes the isolation rule structural instead of a convention. List
queries, logs and default MCP output cannot touch untrusted text by accident.

**Reversal cost.** High. It shapes the schema and every read path.

## 2026-12-07: Dedupe key

**Decision.** `dedupe_key` is always a SHA-256 hex digest, computed from the
provider's event id when one exists, otherwise from the body.

**Why.** The metadata side then never carries a string an attacker chose, and
the unique constraint works on a fixed-size value.

**Reversal cost.** High. Changing it changes which events count as duplicates.

## 2026-12-07: Secrets at rest

**Decision.** Source and destination signing secrets are stored as `bytea`,
encrypted with AES-256-GCM (nonce, ciphertext and tag concatenated), using a key
from an `ENCRYPTION_KEY` environment variable. Implemented in stage 2.

**Why.** A database leak alone should not expose signing secrets.

**Reversal cost.** Medium. Re-encrypting existing rows needs a migration script.

## 2026-12-17: Stored secret layout includes a version byte

**Decision.** Encrypted secrets are stored as
`version (1) || nonce (12) || ciphertext || tag (16)`. Decrypt reads the
version byte first and rejects any unknown value before touching GCM. This
amends the layout recorded under "Secrets at rest" (2026-12-07), which was
`nonce || ciphertext || tag`.

**Why.** A version byte lets a future layout change be distinguished from
corruption, and lets the reader refuse unknown versions before decryption.
One byte per row.

**Reversal cost.** Low while one version exists. Once version 2 exists,
removing the byte means re-encrypting every row.

## 2026-12-17: Key material never leaves the secrets module

**Decision.** `generateKey` and `importKey` both return an opaque `KeyHandle`.
The `CryptoKey` lives in a module-private `WeakMap` and is never returned to
callers. Operations take a handle, not a key. Keys are non-extractable.

**Why.** "Nothing outside touches the primitives" cannot be enforced by
convention — an API that returns the key invites callers to use it. An opaque
handle plus `extractable: false` makes the boundary structural.

**Reversal cost.** Medium. Any caller needing a `CryptoKey` for another
library would require a new API and a new security review.

## 2026-12-17: One error type for crypto failures

**Decision.** Every crypto failure throws `CryptoError` with a constant
message. `error-handler.ts` falls through it to the generic 500 — no
special-casing, no distinguishing codes.

**Why.** Distinguishing "tampered", "wrong key", "malformed", and "invalid
handle" via the thrown error would be an oracle. Indistinguishable failure
is the point.

**Reversal cost.** Low to reverse; high to have made. If diagnostics are
needed later, use a dev-only branch, not distinct errors on the wire.

## 2026-12-17: events has no status column

**Decision.** `events` is immutable after insert. Lifecycle lives on
`deliveries.status` (`pending` / `in_flight` / `delivered` / `dead`); expiry
is inferred from `events.expires_at`. The spec's `events.status` is
deliberately omitted.

**Why.** The real lifecycle is per delivery. Duplicating it onto events
would either drift or require synchronisation, and would break append-only
semantics.

**Reversal cost.** Low. A column is easy to add; the reason not to is
staying honest about mutability.

## 2026-12-17: routes has no surrogate id

**Decision.** PK is `(source_id, destination_id)`. No separate `id` column.
`project_id` is carried for RLS and query convenience.

**Why.** Composite PK prevents duplicate routes at the DB level. The spec
said "id, source_id, destination_id, enabled"; the id is dropped
deliberately.

**Reversal cost.** Low. Adding a surrogate id later is mechanical.

## 2026-12-17: events.dedupe_key uniqueness is composite

**Decision.** `UNIQUE (source_id, dedupe_key)`, not `UNIQUE (dedupe_key)`.
The constraint is named `events_source_id_dedupe_key_key`.

**Why.** The same body from two different sources is not a duplicate.
Scoping uniqueness to the source is the correct semantics. The spec's
"unique on events.dedupe_key" is satisfied, just on the composite.

**Reversal cost.** High. Changing the constraint changes which events count
as duplicates.

## 2026-12-17: events.provider_event_id added

**Decision.** New nullable `text` column for the provider's own event id
(Stripe `evt_…`, Paystack `id`). Nullable for generic webhooks. Not unique
because providers retry with the same id. Partial index on
`(source_id, provider_event_id) WHERE provider_event_id IS NOT NULL`.

**Why.** Provider-side tracing and reconciliation is otherwise a join
through `event_payloads` (untrusted text) or lossy. Backfilling later
requires the payloads to still be in retention.

**Reversal cost.** Low. Drop column and index.

## 2026-12-17: generateKey is development only

**Decision.** `generateKey` returns a random non-extractable key that lives
only in the module's WeakMap — not persisted. Production uses
`importKey(config.encryption_key)`.

**Why.** Calling `generateKey` in production would encrypt data under a key
that dies on next boot. The function exists for tests and local development;
this entry records that so the boundary is not lost.

**Reversal cost.** None — this is a constraint, not a compromise.
