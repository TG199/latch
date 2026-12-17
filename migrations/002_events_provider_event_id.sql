-- 002_events_provider_event_id.sql
--
-- Add events.provider_event_id for provider-side tracing and reconciliation
-- (e.g. Stripe evt_…, Paystack id). Nullable because generic webhooks have
-- no such id. Not unique because providers legitimately retry with the
-- same event id — dedupe stays on (source_id, dedupe_key).

ALTER TABLE events ADD COLUMN provider_event_id text;

CREATE INDEX events_provider_event_idx
  ON events (source_id, provider_event_id)
  WHERE provider_event_id IS NOT NULL;
