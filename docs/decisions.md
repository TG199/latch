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
