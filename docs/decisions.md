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
