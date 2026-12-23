-- Jobs approved before Phase 2 existed never got a tailoring task. Queue one for each, once.
-- (From now on the API queues it in the same transaction as the approval.)
INSERT INTO tasks (type, payload, idempotency_key)
SELECT 'tailor.resume', jsonb_build_object('application_id', a.id::text), 'tailor.resume:' || a.id::text || ':backfill'
FROM applications a
WHERE a.status = 'approved'
  AND NOT EXISTS (
    SELECT 1 FROM tasks t
    WHERE t.type = 'tailor.resume' AND t.payload ->> 'application_id' = a.id::text AND t.status IN ('queued', 'running')
  )
ON CONFLICT (idempotency_key) DO NOTHING;
