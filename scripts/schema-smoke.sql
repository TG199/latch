-- Run with:
--   docker compose exec -T postgres psql -U latch -d latch_db -v ON_ERROR_STOP=1 < scripts/schema-smoke.sql
-- Everything happens inside a transaction that is rolled back at the end.

BEGIN;

INSERT INTO projects (id, name)
VALUES ('00000000-0000-7000-8000-000000000001', 'smoke');

INSERT INTO sources (id, project_id, name, ingest_token)
VALUES ('00000000-0000-7000-8000-000000000002',
        '00000000-0000-7000-8000-000000000001', 'src', 'smoke-token');

INSERT INTO destinations (id, project_id, name, url, signing_secret)
VALUES ('00000000-0000-7000-8000-000000000003',
        '00000000-0000-7000-8000-000000000001', 'dst',
        'https://example.com/hook', decode('00', 'hex'));

INSERT INTO events (id, project_id, source_id, dedupe_key, body_size, body_sha256, expires_at)
VALUES ('00000000-0000-7000-8000-000000000004',
        '00000000-0000-7000-8000-000000000001',
        '00000000-0000-7000-8000-000000000002',
        repeat('a', 64), 2, repeat('b', 64), now() + interval '30 days');

-- 1. The same (source_id, dedupe_key) must not insert a second row.
DO $$
DECLARE inserted integer;
BEGIN
  INSERT INTO events (id, project_id, source_id, dedupe_key, body_size, body_sha256, expires_at)
  VALUES ('00000000-0000-7000-8000-000000000005',
          '00000000-0000-7000-8000-000000000001',
          '00000000-0000-7000-8000-000000000002',
          repeat('a', 64), 2, repeat('b', 64), now() + interval '30 days')
  ON CONFLICT (source_id, dedupe_key) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted <> 0 THEN
    RAISE EXCEPTION 'FAIL: duplicate event was inserted';
  END IF;
END $$;

-- 2. A pending delivery must have next_attempt_at.
DO $$
BEGIN
  BEGIN
    INSERT INTO deliveries (id, project_id, event_id, destination_id, status, next_attempt_at)
    VALUES ('00000000-0000-7000-8000-000000000008',
            '00000000-0000-7000-8000-000000000001',
            '00000000-0000-7000-8000-000000000004',
            '00000000-0000-7000-8000-000000000003', 'pending', NULL);
    RAISE EXCEPTION 'FAIL: pending delivery without next_attempt_at was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $$;

-- 3. Build the full chain below one event.
INSERT INTO event_payloads (event_id, project_id, body, headers, content_type, expires_at)
VALUES ('00000000-0000-7000-8000-000000000004',
        '00000000-0000-7000-8000-000000000001',
        decode('7b7d', 'hex'), '{}'::jsonb, 'application/json', now() + interval '30 days');

INSERT INTO deliveries (id, project_id, event_id, destination_id, next_attempt_at)
VALUES ('00000000-0000-7000-8000-000000000006',
        '00000000-0000-7000-8000-000000000001',
        '00000000-0000-7000-8000-000000000004',
        '00000000-0000-7000-8000-000000000003', now());

INSERT INTO delivery_attempts (id, project_id, delivery_id, attempt_number, started_at)
VALUES ('00000000-0000-7000-8000-000000000007',
        '00000000-0000-7000-8000-000000000001',
        '00000000-0000-7000-8000-000000000006', 1, now());

INSERT INTO attempt_responses (attempt_id, project_id, body_snippet)
VALUES ('00000000-0000-7000-8000-000000000007',
        '00000000-0000-7000-8000-000000000001', 'ok');

-- 4. Deleting the event removes everything below it.
DELETE FROM events WHERE id = '00000000-0000-7000-8000-000000000004';

DO $$
DECLARE leftover integer;
BEGIN
  SELECT (SELECT count(*) FROM event_payloads)
       + (SELECT count(*) FROM deliveries)
       + (SELECT count(*) FROM delivery_attempts)
       + (SELECT count(*) FROM attempt_responses)
  INTO leftover;
  IF leftover <> 0 THEN
    RAISE EXCEPTION 'FAIL: cascade left % rows behind', leftover;
  END IF;
END $$;

SELECT 'schema smoke test passed' AS result;

ROLLBACK;
