-- 003_events_provider_event_id_shape.sql
--
-- `events.provider_event_id` is the one metadata column that stores
-- sender-chosen text. Per the 2026-12-27 exception entry in
-- docs/decisions.md, its shape is constrained so untrusted text cannot
-- reach logs, list queries, or default MCP output via this column.
--
-- Shape: 1–128 chars from [A-Za-z0-9_.:-]. Covers Stripe (evt_…),
-- Paystack (data.id / data.reference), GitHub (UUID with hyphen),
-- Flutterwave. NULL passes — a provider-supplied id that does not match
-- is sanitized to NULL by the ingest handler rather than failing the
-- request (availability over traceability).

ALTER TABLE events
  ADD CONSTRAINT events_provider_event_id_shape
  CHECK (
    provider_event_id IS NULL
    OR provider_event_id ~ '^[A-Za-z0-9_.:-]{1,128}$'
  );
