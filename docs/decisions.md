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

## 2026-12-21: Integration tests run against a separate `latch_test` database

**Decision.** Integration tests use their own database (`latch_test`), configured
only through `.env.test`. Both `migrate:test` and the Jest invocation load it
with `--env-file=.env.test`. `test/int-setup-env.js` runs in `setupFiles` and
throws if `DATABASE_URL` does not contain `latch_test`, before any module can
import `pool.ts`. No `DATABASE_URL` is set in the shell or at CI job level —
process env overrides `--env-file`, so a stray value would silently redirect
both migrate and tests.

**Why.** Integration tests truncate tables between tests. Without the guard, a
drifted env would truncate the dev database. One env file plus one guard
removes the class of accident; a duplicated env in `package.json` or the CI
job would reintroduce it.

**Reversal cost.** Low. The guard is one check; the env file moves with the
scheme. What is hard to reverse is having truncated a non-test database, which
is the point.

## 2026-12-21: Integration tests are serialized and truncate between tests

**Decision.** `test:int` passes `--runInBand` to Jest. `resetDatabase()`
truncates every table in `public` except `schema_migrations` (`RESTART
IDENTITY CASCADE`, dynamic SQL over `pg_tables`), called from `beforeEach` in
each integration test file.

**Why.** One shared Postgres cannot safely run test files in parallel if they
truncate. The alternatives — per-test transactions that roll back, or
per-file `beforeAll` with manual cleanup — either complicate every test or
leave cleanup to discipline. Truncate-per-test is simple and each test starts
from a known state.

**Reversal cost.** Low. If suites grow, the next move is transaction rollback
(parallel-safe) or a template database; both are additive.

## 2026-12-21: Integration tests have their own Jest config

**Decision.** `jest.int.config.js` is a second config: `testMatch` is
`**/*.int.test.ts`, `setupFiles` is `test/int-setup-env.js`. `jest.config.js`
ignores `*.int.test.ts` via `testPathIgnorePatterns`.

**Why.** Unit tests must run without a database. A single config with
conditional setup would make `npm test` depend on `DATABASE_URL` being
unset — a fragile rule. Two files express "two kinds of tests" directly.

**Reversal cost.** Low.

## 2026-12-21: CI runs integration tests in their own job

**Decision.** `.github/workflows/ci.yml` gains an `integration` job beside
`checks` and `migrations`. Its Postgres service container uses the same
credentials and database name as `.env.test`, and the job has no job-level
`env:` block — env comes from `--env-file=.env.test` only.

**Why.** The `migrations` job sets `DATABASE_URL` at job level and points at
`latch_db` with a different password. Reusing it would require converting its
steps to `--env-file` and changing its service — three coupled changes where a
failure could not be attributed to one cause. A separate job costs one more
VM setup and keeps each job's failure mode self-evident.

**Reversal cost.** Low. Merging jobs later is a YAML edit.

## 2026-12-21: SWC transform options for Jest ESM

**Decision.** Both Jest configs configure `@swc/jest` with
`jsc.parser.tsx: false` and `module: { type: "es6" }`, in addition to
`extensionsToTreatAsEsm` and `--experimental-vm-modules`.

**Why.** Under Jest's ESM mode, SWC's default CommonJS output reaches the ESM
loader with TypeScript generics unstripped — `<R extends ...>` in `pool.ts`
fails as `SyntaxError: Unexpected token '<'`. The two options force TS-mode
parsing and ESM output. This is not obvious from any error message; the error
points at the loader, not the transform.

**Reversal cost.** None — the options are required to run tests at all. If a
future Jest or SWC release makes them unnecessary, removing them is a
two-line edit.

## 2026-12-21: Pool teardown per integration test file, for now

**Decision.** `db.int.test.ts` calls `pool.end()` in `afterAll`. The helper
does not end the pool.

**Why.** Jest exits non-zero if the event loop is held open by a live client;
`afterAll` is the simplest way to release it with one int test file.

**Reversal cost.** Low but expected. A second int test file will race on the
shared singleton — the first file's `afterAll` ends the pool, the second
file's queries fail. At that point move `pool.end` to a `globalTeardown`
entry in `jest.int.config.js`.

## 2026-12-22: Seed script is idempotent via fixed UUIDs

**Decision.** `src/db/seed.ts` hardcodes three UUIDv7s (project, source,
destination) and uses `ON CONFLICT (id) DO NOTHING` on each insert. After the
transaction, it reads `ingest_token` back by id rather than using the freshly
generated token — so re-runs print the same URL and preserve the row from the
first run.

**Why.** Re-running a seed on a working dev DB is routine (branch switching,
schema unchanged). Fixed IDs make that a no-op; `ON CONFLICT DO UPDATE`
would rotate the token every run and orphan any bookmark or curl command.

**Reversal cost.** Low. Changing the seed to "fresh DB only" is one flag; a
`--rotate-token` mode would be a separate command.

## 2026-12-22: Seed prints the ingest URL via `console.log`, not the logger

**Decision.** The URL goes to stdout as `POST /in/<token>`, one line, no
JSON wrapper. The logger is not used.

**Why.** `LOG_LEVEL=silent` (which CI and test setups set) would suppress a
`logger.info` — the one line the script exists to emit. The logger also wraps
output in JSON, which makes the token harder to copy. `console.log` is
unconditional stdout and plain text.

**Reversal cost.** None.

## 2026-12-24: Raw body parser is route-scoped to /in

**Decision.** `express.raw({ type: () => true, limit: "1mb" })` is mounted
only on `POST /in/:ingestToken`. No global `express.json()` or
`express.urlencoded()`. `type: () => true` (not `'*/*'`) so requests with no
Content-Type header still get parsed.

**Why.** Webhook signatures are computed over the exact wire bytes.
Parsing JSON (whichever parser comes first) consumes those bytes; re-serializing
the parsed object produces different bytes (whitespace, key order, escapes)
and the HMAC would never match. Route-scoping also means future JSON routes
can mount their own parser without colliding.

**Reversal cost.** Low. Moving a parser mount is one line. What is hard to
reverse is having let a global parser run before this route — every webhook
provider's signature verification would break.

## 2026-12-24: Unknown-token and inactive-source both return the same 404

**Decision.** One query (`WHERE ingest_token = $1 AND is_active = true`)
returns 0 rows for both cases; one `throw new ApiError(404, "NOT_FOUND", "not
found")` in a single branch. No branch distinguishes them, no message differs,
no timing differs.

**Why.** Same reasoning as the CryptoError decision — an attacker enumerating
tokens should not be able to distinguish "exists but disabled" from "doesn't
exist" from response shape. The integration test compares the two 404s
byte-for-byte (status, body, content-type, content-length; skipping Date).

**Reversal cost.** Low to reverse; high to have made. Adding a distinct
message is one line and an oracle.

## 2026-12-24: 413 is normalized through ApiError, not special-cased in error-handler

**Decision.** The `express.raw` middleware is wrapped; a body-parser
`PayloadTooLargeError` (`type: 'entity.too.large'`) is caught and re-thrown
as `new ApiError(413, "PAYLOAD_TOO_LARGE", "payload too large")`. The
existing `error-handler.ts` `err instanceof ApiError` branch serializes it.

**Why.** Keeps the error handler body-parser-unaware. The alternative — a
branch in `error-handler.ts` matching `err.type === 'entity.too.large'` —
would couple the error handler to a third-party library's error shape.
Also, without a 413 path, body-parser's error falls through to the generic
500 — the "watch out" the spec named.

**Reversal cost.** None.

## 2026-12-25: Generic HMAC-SHA256 verification

**Decision.** Inbound webhooks on `provider = 'generic'` with a non-null
`sources.signing_secret` are verified by HMAC-SHA256. The signature is read
from the `x-webhook-signature` header as a 64-char hex digest of
HMAC-SHA256(secret, rawBody). The signing secret is decrypted via
`secrets.decrypt` and used as UTF-8 bytes for the HMAC key. Comparison is
`crypto.timingSafeEqual` after a buffer-length check. The hash input is the
raw request body from `express.raw`, never a parsed/re-serialized JSON.

**Why.** Step 8's contract: forged requests are rejected before any write.
The "hash raw bytes" rule is why Step 7 mounted `express.raw` on this route
only — JSON parsers reorder and re-whitespace keys, so an HMAC over the
normalized form would never match what the provider signed.

**Reversal cost.** Medium. The wire format (header name, hex encoding) is
what provider and Latch agree on; changing it means every source is
reconfigured.

## 2026-12-25: One 401 for all HMAC failure modes

**Decision.** Missing signature header, wrong-length hex, non-hex value, and
value mismatch all produce `ApiError(401, "UNAUTHORIZED", "invalid
signature")` — same status, same body. No branch distinguishes them.
`timingSafeEqual` is called only after both buffers are confirmed equal in
length; the length-check's early return is not secret-dependent (32-byte
SHA-256 is public).

**Why.** Same principle as the 404 oracle (Step 7) and CryptoError (Step 2):
distinguishing "bad format" from "bad value" from "missing" helps a probing
attacker. Collapse to one response.

**Reversal cost.** Low. A `cause` field or message detail can be added if
debugging requires it — but never on the wire.

## 2026-12-25: Null signing_secret skips HMAC; unknown provider fails closed

**Decision.** A source with `signing_secret IS NULL` skips HMAC (per the
schema comment: "Null means the source does not verify signatures"). A source
with `provider != 'generic'` and a non-null `signing_secret` returns 401
(fail-closed) — provider-specific HMAC schemes (Stripe's base64 +
timestamp, GitHub's `sha256=` prefix, etc.) are not implemented yet; silently
accepting an unverified webhook is worse than rejecting.

**Why.** Two possible defaults for a source whose verification scheme isn't
implemented: accept without checking (leaks a vuln if the source is real), or
reject (breaks the source until the scheme lands). Reject is honest — the
operator sees 401s and knows the provider isn't supported yet. Add support in
a later step; the source configuration stays.

**Reversal cost.** Low. The provider→config map will be filled in as each
provider is implemented; `generic` is the only entry today.

## 2026-12-25: `secrets` threaded through router factory

**Decision.** `handleIngest` became `createHandleIngest(secrets)` and
`ingestRouter` became `createIngestRouter(secrets)`. The router factory is
called from `app.ts` with the `secrets` object from `AppDeps`.

**Why.** HMAC verification needs `secrets.decrypt` in the handler; `secrets`
is already in `AppDeps` (it was passed through in Step 5, unused until now).
Following the `createHealthRouter(checks)` pattern from `health.routes.ts`
keeps the wiring consistent — the deps enter at the factory, not at a
singleton.

**Reversal cost.** Low. Moving to a different deps mechanism (middleware
attaching to `req`) is a small refactor.

## 2026-12-25: Dedupe key computation with "id:" / "body:" prefixes

**Decision.** `computeDedupeKey({providerEventId, body})` in
`src/crypto/dedupe.ts`. If `providerEventId` is truthy, the key is
`SHA-256("id:" + providerEventId)`. Otherwise it is
`SHA-256("body:" + rawBodyBytes)`. Empty string id is treated as absent
(falls back to the body prefix). Return value is lowercase 64-char hex,
matching the schema CHECK `^[0-9a-f]{64}$` on `events.dedupe_key`.

**Why the prefixes.** Domain separation. Without them, a provider's
`id = "abc"` and a body of `"abc"` would hash to the same value and one
would be silently deduped as a duplicate of the other. The prefixes are
load-bearing — a future contributor might be tempted to drop them "because
it's cleaner," but that reintroduces the collision class. Tests assert the
two inputs produce different keys.

**Why raw bytes for body.** `createHash().update(buffer)` hashes the actual
bytes. `body.toString("utf8")` (the tempting alternative) substitutes
U+FFFD for invalid UTF-8 — two distinct binary bodies collapse to the same
key. Test asserts two single-byte bodies (0xff vs 0xfe) produce different
keys; that test only passes if the raw bytes are used.

**Why object arg, not positional.** `providerEventId` is optional/absent;
`body` is always present. Named fields make the call sites readable and
allow future fields (e.g. per-provider scheme) without a callsite audit.

**Reversal cost.** High. The dedupe key is the identity of an event — what
UNIQUE (source_id, dedupe_key) compares against. Changing the prefix or
encoding changes which events count as duplicates and which existing rows a
re-delivered webhook matches against. Changing it needs a migration + a
backfill of existing events, or explicit acknowledgement that existing
dedupe state is reset (all events after the change get fresh keys).

## 2026-12-26: Retention comes from RETENTION_DAYS, default 30

**Decision.** `config.retentionDays` reads `RETENTION_DAYS` via `asInt`,
default 30, range 1–365. Used for both `events.expires_at` and
`event_payloads.expires_at` in the ingest transaction, computed SQL-side as
`NOW() + ($n * INTERVAL '1 day')`.

**Why.** Both `expires_at` columns are NOT NULL with no DB default; the
value must come from config per the spec. SQL-side `NOW()` matches the
`received_at` / `created_at` defaults — same transaction clock, no skew
between app and DB.

**Reversal cost.** Low. Splitting into two windows (`RETENTION_DAYS` and
`PAYLOAD_RETENTION_DAYS`) is additive; the schema comment already allows
payload expiry to be earlier than the event's.

## 2026-12-26: UUIDv7 helper, used for event/payload/delivery IDs

**Decision.** `src/crypto/uuid.ts` provides `uuidv7()` — hand-rolled, zero
deps (~15 lines). Used for `events.id`, `event_payloads.event_id`,
`deliveries.id` in the ingest transaction.

**Why.** Schema comment says "UUIDv7 generated by the application." v7 sorts
lexicographically by creation timestamp (48-bit Unix-ms prefix) — useful for
ORDER BY id as a proxy for creation order and PK locality. The tests use
`randomUUID()` (v4) for `projects.id` / `sources.id` because they don't
assert ordering; consistency in the ingest path is what matters.

**Reversal cost.** Low. Swapping to v4 is a one-line change; switching
packages (`uuid@11`) is add-only. What would be hard: if any consumer starts
relying on the timestamp-in-id property, dropping v7 for v4 breaks it.

## 2026-12-26: body_sha256 and dedupe_key are two distinct hashes

**Decision.** `events.body_sha256` = `SHA-256(body)` (raw bytes).
`events.dedupe_key` for generic provider = `SHA-256("body:" + body)`
(prefixed, per Step 9). Both stored on the events row.

**Why.** `body_sha256` is a verification hash — proves the stored payload
bytes are unchanged, lets a future check compare with an out-of-band hash.
`dedupe_key` is the identity in `UNIQUE (source_id, dedupe_key)` — the
prefix from Step 9 domain-separates id-based keys from body-based keys. One
cannot be derived from the other (SHA-256 is one-way); both must be computed
and stored.

**Reversal cost.** High — changing the dedupe key format changes which
events count as duplicates. body_sha256 is low-cost to change since no
constraint compares against it.

## 2026-12-26: Duplicate path returns 200 with status: duplicate

**Decision.** When `INSERT ... ON CONFLICT DO NOTHING RETURNING id` yields
zero rows, the handler reads the existing event's ID via a follow-up SELECT
in the same transaction, commits, and returns `200 { status: "duplicate",
eventId: <existing> }`. Not a 409, not an error.

**Why.** The spec explicitly says duplicate is not an error. A 4xx would
imply the client did something wrong; on webhook redelivery the client is
the provider doing its job. 200 + `status: "duplicate"` lets the provider
stop retrying, and the eventId lets it correlate.

**Reversal cost.** Low — but consider the caller contract: providers that
treat 4xx as "will retry" would loop. 200 is what webhook semantics expect.

## 2026-12-26: provider_event_id is NULL for the generic provider

**Decision.** The events INSERT passes `NULL` for `provider_event_id` on the
generic path (the column was added in migration 002, nullable). Per-provider
extraction (Stripe `evt_…`, Paystack `id`) is future work when those
providers are implemented.

**Why.** The generic provider has no provider event id — the request came
from a customer system that doesn't follow a known convention. `NULL` is
honest. The dedupe_key for generic is computed from body bytes only.

**Reversal cost.** Low. When a provider-specific scheme is added, its
extractor populates this column; the schema is ready.

## 2026-12-26: Headers stored verbatim in Step 10; Step 11 redacts

**Decision.** `event_payloads.headers` receives `req.headers` as-is. Step 11
adds the redaction layer (strip `authorization`, `cookie`, etc.).

**Why.** The column is `jsonb NOT NULL`; something must be inserted. Storing
raw makes Step 11 a modification of the same code path rather than a
first-time addition. `event_payloads` is the untrusted-side isolation table
(read by the delivery worker and the explicit payload endpoint only, never
in list queries or logs — decision D-008), so raw storage is contained.

**Reversal cost.** None — Step 11 is planned to change it.

## 2026-12-26: Response body of POST /in/:token

**Decision.** `{ status: "created" | "duplicate", eventId: string }` — both
paths return 200.

**Why.** Replaces Step 7's placeholder `{ received: true, bytes: N }`. The
`status` distinguishes create from duplicate; `eventId` lets the caller
correlate with the events table or a future API. Two values in one field
(boolean or a string enum) both work; the string is more readable in logs.

**Reversal cost.** Low — a client contract change; fine while pre-launch.

## 2026-12-26: deliveries.next_attempt_at is NOW() for pending rows

**Decision.** When inserting a pending delivery, set `next_attempt_at = NOW()`.

**Why.** The deliveries table has `CHECK (status <> 'pending' OR
next_attempt_at IS NOT NULL)` — a `pending` row without `next_attempt_at`
fails the insert. `NOW()` means "ready for the worker's next poll," which is
the right semantics. The partial index `deliveries_due_idx` (WHERE status =
'pending') is what the worker scans; the row is visible immediately.

**Reversal cost.** Low. If a future step wants a grace period, the value
becomes `NOW() + interval`; no schema change.

## 2026-12-26: Transaction is one client, single BEGIN/COMMIT/ROLLBACK

**Decision.** Ingest runs all four statements (events insert, payload insert,
routes JOIN destinations SELECT, per-destination deliveries INSERT) on a
single `pool.connect()` client inside `BEGIN`/`COMMIT`, with `ROLLBACK` in
catch and `client.release()` in finally.

**Why.** `pool.query('BEGIN')` would run BEGIN and the INSERTs on potentially
different pooled connections — no transaction. Single client guarantees one
connection; single COMMIT makes the atomicity claim real. The ROLLBACK in
catch is wrapped in try/catch so a dead-connection rollback doesn't mask the
original error.

**Reversal cost.** None — this is the contract that makes Step 10 atomic.

## 2026-12-26: Duplicate path commits the empty transaction

**Decision.** On the duplicate path, after the `SELECT id FROM events`,
`COMMIT` is called (rather than `ROLLBACK`).

**Why.** Nothing was written — either would work. COMMIT reads as "this
transaction completed successfully (with zero changes)" and matches the
spec's wording. ROLLBACK would be equally valid; noted here so a future
reader doesn't wonder if it's a bug.

**Reversal cost.** None.

## 2026-12-26: Deliveries are inserted per-destination, not in one multi-row INSERT

**Decision.** The fanout query returns N destinations; N individual INSERT
statements follow inside the transaction.

**Why.** Typical N ≤ 10 (sources usually route to 1–3 destinations), so N
round-trips is cheap. Multi-row INSERT optimization requires building the
VALUES clause dynamically (string building with placeholders) — more code,
more bug surface for negligible benefit at this scale.

**Reversal cost.** Low. If N grows large, switch to one multi-row INSERT;
the transaction boundary stays the same.

## 2026-12-26: Header redaction on event_payloads write

**Decision.** `redactHeaders(IncomingHttpHeaders): IncomingHttpHeaders` in
`src/http/redact.ts`, applied in `handleIngest` at the single write site
(`const headersJson = redactHeaders(req.headers)`). The sensitive set is
exactly the three from the spec: `authorization`, `cookie`,
`proxy-authorization`. Provider signatures (`Stripe-Signature`,
`X-Hub-Signature-256`, etc.) are **not** redacted — they're HMACs, not
credentials.

**Why.** Some inbound headers carry credentials. Storing them verbatim in
`event_payloads.headers` would defeat the untrusted-side isolation guarantee
(decision D-008) — anyone reading a payload row would see the customer's
Bearer token. Redaction happens at write, not at read; storing the raw value
and redacting on read would leave it in the DB.

**Reversal cost.** Adding to the sensitive set changes what future rows
contain — an additive payload-contract change. Removing a name from the set
would leak previously-redacted values on future rows (not retroactive).

## 2026-12-26: Redaction is case-insensitive, output preserves key casing

**Decision.** `SENSITIVE_HEADERS` is a lowercase `Set`. The check does
`key.toLowerCase()` before membership, and writes `out[key] = ...` — so
`Authorization` (title case) → output key `Authorization` (preserved), value
`[REDACTED]`.

**Why.** HTTP header names are case-insensitive per RFC 9110; a
case-sensitive match would let `Authorization` slip through while `authorization`
is caught. Node's HTTP server lowercases `req.headers` before the handler in
practice — but the function is exported and could be called with any casing
(later middleware, tests, non-Node callers). Case-insensitivity in the
function means it works regardless of caller behavior.

**Preserve key casing in the output** because the stored row should reflect
what the provider actually sent; lowercasing everything would be an unnecessary
normalization that hides the wire form.

**Reversal cost.** Low.

## 2026-12-26: Redaction marker is "[REDACTED]"

**Decision.** `REDACTED_MARKER = "[REDACTED]"` — uppercase, bracketed.
Exported from `src/http/redact.ts` so tests assert against the same value the
code uses.

**Why.** Matches the spec's "Done when" wording. Uppercase + brackets stand
out in logs and DB dumps. It's not `""` or `null` — those would be
indistinguishable from "header not sent" (missing key) or "header explicitly
empty", and the spec's contract is "the key was sent, we redacted its value".

**Reversal cost.** Low to change going forward. Old rows carry the old
marker — no retroactive cleanup, same as the sensitive-list addition.

## 2026-12-26: Redaction is non-mutating; array values collapse

**Decision.** `redactHeaders` returns a fresh object; the caller's object is
untouched. Multi-value sensitive headers (e.g. `cookie: ["a=1", "b=2"]`)
collapse to a single `string` marker.

**Why non-mutating.** `req.headers` may be read again by later middleware
(a logging middleware, a debug handler). Mutating it would silently change
what they see. A pure function is easier to test (`expect(input).toEqual(snapshot)`
after call).

**Why collapse arrays.** A `string[]` → `["[REDACTED]", "[REDACTED]"]` would
leak "how many cookie headers the request had" — useless information to
expose, and it complicates consumers that expect a string value. Collapsing
gives a uniform `string` output for every sensitive header.

**Reversal cost.** Low.

## 2026-12-26: No retroactive cleanup of pre-Step-11 rows

**Decision.** Existing `event_payloads.headers` rows written before this
change are not retroactively redacted. No migration, no one-off script.

**Why.** Only dev/test data exists at this point. A retroactive redaction
would need either a SQL reimplementation of `redactHeaders` (duplication) or
a Node one-shot script (more surface area than the zero-value change is
worth). If a truly clean dev state is wanted, `TRUNCATE event_payloads` does
it in one statement.

**Reversal cost.** None — a future migration that redacts existing rows can
be added if it ever becomes necessary (e.g. if production somehow shipped
before this decision).

## 2026-12-27: DB infrastructure failures return 503, code DATABASE_ERROR

**Decision.** `isDbInfraError(err)` in `src/db/errors.ts` classifies errors
into "DB unreachable" (503) vs "DB reached and rejected us" (500). The error
handler gains a branch between the ApiError check and the generic 500 that
returns `{ status: 503, code: "DATABASE_ERROR", message: "service unavailable" }`
and logs the full error server-side as `"database unavailable"`.

**Classifier signals.** SQLSTATE class 08 (`08000`, `08003`, `08006`,
`08001`, `08004`), server state (`57P01`, `57P02`, `57P03`), connection
exhaustion (`53300`), network codes (`ECONNREFUSED`, `ECONNRESET`,
`ETIMEDOUT`, `EPIPE`), and pg-pool's connect-timeout message (no code
attached, message is the only signal).

**Boundary.** Constraint violations (`23xxx`), syntax (`42601`), undefined
column/table (`42703`, `42P01`), type errors (`22xxx`) stay 500 — those are
bugs, not outages. The rule is "DB unreachable → 503, DB reached and
rejected → 500." A future contributor adding a 23xxx to the classifier
would break the contract.

**Response body is a fixed string.** No `err.message`, no `err.detail`, no
host/port from the error text. The log line has the real error.

**Reversal cost.** Low. Removing the branch returns to 500-everything.

## 2026-12-27: Classifier lives in src/db/errors.ts, returns boolean

**Decision.** `isDbInfraError` is in `src/db/errors.ts` and returns
`boolean`, not an `ApiError`. The HTTP layer decides what to do with true.

**Why.** The classifier is about Postgres error vocabulary — it doesn't
need HTTP context. Future consumers (workers, CLI scripts) can also ask
"should I retry on this?" without importing the HTTP error types. The
`ApiError(503, ...)` construction stays in `error-handler.ts` where the
HTTP response is actually being built.

**Reversal cost.** Low.

## 2026-12-27: No in-app retry on DB failure

**Decision.** On 503, the app does not retry the ingest internally. The
webhook provider's own retry policy handles it — the provider sees 503,
backs off, and retries. App-side retry would multiply load against a
struggling DB.

**Why.** Standard webhook semantic: 5xx means "retry later." The provider
has a retry loop; duplicating it in the app would mean two retry schedulers
racing each other. The 503 tells the provider "try again" without the app
needing to know when.

**Reversal cost.** Low — a job queue with backoff could be added later, but
that's the worker's domain (Step 13+), not the ingest path.

## 2026-12-27: Rollback guarantee is structural, verified by mutation test

**Decision.** The transaction rollback (Step 10's `BEGIN`/`COMMIT`/`ROLLBACK`
on a single `pool.connect()` client) is the mechanism that guarantees "no
partial rows." Step 12 verifies it with a test that injects a failure into
the `INSERT INTO event_payloads` and asserts `events` count is 0 afterward.

**Why.** Without the test, a refactor that splits the transaction into
multiple `pool.query()` calls (the trap from Step 6's seed) would silently
lose the atomicity — every individual statement would still succeed, but a
mid-tx failure would leave a half-written event. The mutation test
(remove `ROLLBACK` from `handleIngest` → events row survives → test fails)
is the "remove the guard and see the test fail" check from Step 3's pattern.

## 2026-12-27: events.provider_event_id — correction to the isolation rule

**Decision.** The 2026-12-17 entry that added `events.provider_event_id`
(by convenience, for tracing) violated the isolation rule from D-008
("metadata tables hold no sender-chosen text") without acknowledging it.
This entry records the correction. The column stays; its shape is
constrained and its output is disciplined.

**Correction.**

- Migration `003_events_provider_event_id_shape.sql` adds CHECK
  `^[A-Za-z0-9_.:-]{1,128}$` on non-NULL values. NULL passes.
- `src/db/provider-event-id.ts` exports `sanitizeProviderEventId(sourceId,
raw)`: returns the value when it matches the shape (or null); returns
  null and logs a warning when it does not. Ingest never fails over a
  malformed id — the request succeeds with NULL `provider_event_id`.
- The offending value is NEVER logged — only `{ sourceId, length }`.
  Logging the offending text would recreate the log-injection vector the
  constraint exists to prevent.
- `provider_event_id` is treated as **untrusted for output**: excluded
  from default list queries and default MCP output. Display requires an
  explicit "get event detail" endpoint — same treatment as
  `event_payloads` text (D-008).
- `dedupe_key` is unaffected — it is `SHA-256("id:" + raw)`, safe
  regardless of the raw id's shape. A value that does not fit the regex
  still produces a valid dedupe key (hashed); only `provider_event_id`
  becomes NULL.

**Why keep the column at all.** Traceability and provider-side
reconciliation. Without it, finding a Latch event from a Stripe/Paystack
event id requires hashing the id yourself and looking up by `dedupe_key` —
workable, but the raw id is what a human recognizes.

**Options considered and rejected.**

- **Drop the column** — loses direct traceability; correlation becomes
  hash-and-lookup only.
- **Move to `event_payloads`** — makes correlation a join to a table that
  is (deliberately) excluded from list queries; the metadata-side lookup
  benefit disappears.
- **Store only a hash** — same as the first option's consequence.

**Reversal cost.** Low. The constraint can be relaxed by a future migration
if a provider ships ids with unexpected characters. The current regex
covers Stripe, Paystack, GitHub, Flutterwave.

**Watch-out for future endpoints.** Whoever builds the event list endpoint
or the MCP tools — `provider_event_id` must not appear in default output.
Safe text for _storage_ (constraint-enforced), not for _display_.

## 2026-12-28: Per-provider verification table replaces the hardcoded generic branch

**Decision.** `src/crypto/providers.ts` exports `PROVIDERS: Record<string,
ProviderVerifier>`. Each entry owns `verify({ secret, body, getHeader, now })`
and `extractProviderEventId(body)`. `handleIngest` looks up
`PROVIDERS[source.provider]` and delegates. A provider not in the table with
a non-null `signing_secret` → 401 (fail closed, unchanged from Step 8). The
`generic` entry is behaviour-identical to the old inline branch
(`x-webhook-signature`, HMAC-SHA256 hex over raw body).

**Why.** Adding a provider had been `if (provider !== "generic") throw` —
growing into a chain per provider. The table makes each provider a
self-contained entry; "unknown provider → fail closed" is the same rule.

**Reversal cost.** Low.

## 2026-12-28: Paystack verification — current header primary, legacy presence-gated fallback

**Decision.** The `paystack` entry verifies, in order:

1. `Paystack-Signature` if present — `t=<ts>,v1=<kid>:<hex>` (multiple v1
   entries checked, unknown fields ignored); HMAC-SHA512 hex (128 chars)
   over `${t}.` + raw body; reject when |now − t| > 300s; the secret
   includes any `whsec_` prefix (no stripping).
2. `X-Paystack-Signature` only when the current header is ABSENT —
   HMAC-SHA512 hex over the raw body, no timestamp.

**Docs facts (checked 2026-12-27, not memory).** Hex encoding (128 chars),
HMAC-SHA512, signed content is the timestamped variant `t.` + raw body,
±300s window, multiple v1 for secret rotation.

**Fallback is presence-gated, not check-gated.** A present-but-invalid
`Paystack-Signature` does not fall through to the legacy header — an
attacker able to forge the weaker legacy signature must not win when the
stronger header is present.

**Reversal cost.** Medium — the wire format is the contract with Paystack.

## 2026-12-28: provider_event_id extracted per provider; dedupe key uses the id prefix

**Decision.** `extractProviderEventId` runs for every request whose
provider is in the table: generic → null (body-based dedupe, unchanged);
paystack → `data.id ?? data.reference` as a string (null on absent or
unparseable body). The raw extracted id is what `computeDedupeKey` hashes —
`SHA-256("id:" + raw)` — implementing the Step 9 "id:" branch that generic
never exercised. The stored column value is
`sanitizeProviderEventId(sourceId, raw)` — NULL when the id does not match
`^[A-Za-z0-9_.:-]{1,128}$` (per the 2026-12-27 exception entry), with the
warn log `{ sourceId, length }`.

**Consequence.** A Paystack redelivery with the same `data.id` but different
body bytes dedupes by id — correct, because the provider retries the same
event with the same id. A malformed id still yields a valid dedupe_key
(hashed) but NULL provider_event_id — traceability degrades, availability
does not.

**Reversal cost.** High for the dedupe identity (changing the key format

## 2026-12-30: Paystack dedupe identity is body-based, not data.id-based

**Correction to 2026-12-28.** That entry said the raw extracted id from
`extractProviderEventId` feeds `computeDedupeKey`. That was wrong for
Paystack: `data.id` identifies the transaction/transfer, not the event.
`transfer.success` and `transfer.reversed` for the same transfer share
`data.id`, so an id-prefixed dedupe key collided them — the second event
was returned as `duplicate` and dropped. Also: an object-valued `data.id`
stringified to `"[object Object]"`, colliding every such event.

**Fix.**

- `ProviderVerifier` has two now-distinct methods:
  - `extractProviderEventId(body): string | null` — **tracing only**, stored
    in `events.provider_event_id` after `sanitizeProviderEventId`.
  - `dedupeIdentity(body): string | null` — feeds `computeDedupeKey`.
    Null → body hash (`"body:" + rawBody`).
- Paystack's `dedupeIdentity` returns `null` → body-based dedupe.
  Paystack retries resend the same body, so retries still dedupe; distinct
  events (different event name, different amount, different timestamp)
  have different bodies and always create distinct rows.
- Generic's `dedupeIdentity` returns `null` (unchanged).
- `extractPaystackEventId` accepts only strings and numbers — an object /
  array / boolean `data.id` is now rejected (`asExtractableString`), with
  `data.reference` as the fallback. Empty string and non-finite numbers
  return null.

**Generalisation.** `"id:" + providerEventId` as a dedupe key is only
correct when the provider's id is a _true event id_ — Stripe `evt_*`,
GitHub delivery id. For providers whose "id" identifies a resource
(Paystack's `data.id`), the dedupe identity is `null` and the body hash
wins. The `"id:"` prefix branch of `computeDedupeKey` stays — for Stripe.

**Reversal cost.** High for the dedupe format (what counts as duplicate
changes); low for the tracing side.
