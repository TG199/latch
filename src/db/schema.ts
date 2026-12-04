export const schemaSql = `-- Latch: every webhook lands
-- Postgres schema, v1 draft (inbound webhooks)

CREATE TYPE provider_kind AS ENUM ('generic', 'paystack', 'flutterwave', 'stripe');
CREATE TYPE destination_status AS ENUM ('active', 'paused', 'circuit_open');
CREATE TYPE delivery_status AS ENUM ('pending', 'in_flight', 'delivered', 'dead');

-- Tenancy -------------------------------------------------------------

CREATE TABLE projects (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id            uuid PRIMARY KEY,
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name          text NOT NULL,
  key_prefix    text NOT NULL,            -- shown in the UI, e.g. "lk_live_ab12"
  key_hash      text NOT NULL UNIQUE,     -- store a hash, never the raw key
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Configuration -------------------------------------------------------

-- Where webhooks come from. Each source gets its own ingest URL.
CREATE TABLE sources (
  id              uuid PRIMARY KEY,
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name            text NOT NULL,
  ingest_token    text NOT NULL UNIQUE,   -- the unguessable part of /in/:token
  provider        provider_kind NOT NULL DEFAULT 'generic',
  signing_secret  text,                   -- encrypted at rest; null = no verification
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Where webhooks get forwarded to (the customer's server).
CREATE TABLE destinations (
  id                    uuid PRIMARY KEY,
  project_id            uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name                  text NOT NULL,
  url                   text NOT NULL,
  headers               jsonb NOT NULL DEFAULT '{}',
  signing_secret        text NOT NULL,            -- encrypted at rest; Latch signs forwarded requests with it
  timeout_ms            integer NOT NULL DEFAULT 10000,
  max_attempts          integer NOT NULL DEFAULT 8,
  status                destination_status NOT NULL DEFAULT 'active',
  consecutive_failures  integer NOT NULL DEFAULT 0,   -- drives the circuit breaker
  circuit_opened_at     timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now()
);

-- Fan-out: one source can feed many destinations.
CREATE TABLE routes (
  source_id       uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  destination_id  uuid NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  is_enabled      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (source_id, destination_id)
);

-- Traffic -------------------------------------------------------------

-- One row per webhook received. Immutable after insert.
CREATE TABLE events (
  id                uuid PRIMARY KEY,     -- use UUIDv7 so ids sort by time
  project_id        uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_id         uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  dedupe_key        text NOT NULL,        -- provider event id, or hash of the body
  method            text NOT NULL,
  headers           jsonb NOT NULL,
  body              bytea NOT NULL,       -- raw bytes; signatures break if re-serialized
  content_type      text,
  signature_valid   boolean,              -- null when the source has no secret
  received_at       timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL, -- retention cutoff, purged by a job
  UNIQUE (source_id, dedupe_key)          -- this is what drops duplicates at ingest
);

CREATE INDEX events_project_received_idx ON events (project_id, received_at DESC);
CREATE INDEX events_expires_idx ON events (expires_at);

-- One row per (event, destination). This is the unit that retries and replays.
CREATE TABLE deliveries (
  id               uuid PRIMARY KEY,
  event_id         uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  destination_id   uuid NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  status           delivery_status NOT NULL DEFAULT 'pending',
  attempt_count    integer NOT NULL DEFAULT 0,   -- lifetime total, never reset
  round_attempts   integer NOT NULL DEFAULT 0,   -- retry budget; reset to 0 on replay
  next_attempt_at  timestamptz,           -- when the scheduler should try again
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, destination_id)
);

-- The reconciler uses this to find work Redis may have lost.
CREATE INDEX deliveries_due_idx
  ON deliveries (next_attempt_at)
  WHERE status = 'pending';

CREATE INDEX deliveries_destination_idx ON deliveries (destination_id, status);

-- Append-only history: every HTTP try against a destination.
CREATE TABLE delivery_attempts (
  id                uuid PRIMARY KEY,
  delivery_id       uuid NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  attempt_number    integer NOT NULL,
  started_at        timestamptz NOT NULL,
  duration_ms       integer,
  response_status   integer,              -- null on timeout or network error
  response_snippet  text,                 -- first ~1 KB of the response body
  error             text,
  UNIQUE (delivery_id, attempt_number)
);
`;
