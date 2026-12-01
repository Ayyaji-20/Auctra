-- Rejecting either subject now rejects the whole pair. Cases rejected before
-- that rule can still be OPEN with one REJECTED subject, so they keep showing
-- under Awaiting approval. Close them the way a pair rejection does.
WITH broken AS (
  SELECT rc.id
  FROM review_cases rc
  WHERE rc.status = 'OPEN'
    AND jsonb_typeof(rc.approval_state -> 'subjects') = 'array'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(rc.approval_state -> 'subjects') AS subject
      WHERE subject ->> 'status' = 'REJECTED'
        AND (subject ->> 'cycle')::int = rc.approval_cycle
    )
),
closed AS (
  UPDATE review_cases rc
  SET status = 'REJECTED',
      closed_at = COALESCE(rc.closed_at, now()),
      version = rc.version + 1,
      updated_at = now(),
      approval_state = jsonb_set(
        rc.approval_state,
        '{subjects}',
        (
          SELECT jsonb_agg(
            CASE
              WHEN (subject ->> 'cycle')::int = rc.approval_cycle
                THEN jsonb_set(subject, '{status}', '"REJECTED"')
              ELSE subject
            END
          )
          FROM jsonb_array_elements(rc.approval_state -> 'subjects') AS subject
        )
      )
  WHERE rc.id IN (SELECT id FROM broken)
  RETURNING rc.id
),
steps AS (
  UPDATE review_case_approval_steps step
  SET status = 'CANCELLED', updated_at = now()
  WHERE step.review_case_id IN (SELECT id FROM closed)
    AND step.status IN ('PENDING', 'BLOCKED')
  RETURNING step.id
)
UPDATE ingestion_candidates candidate
SET status = 'REJECTED',
    queue_disposition = 'RESOLVED',
    version = candidate.version + 1,
    updated_at = now()
WHERE candidate.review_case_id IN (SELECT id FROM closed)
  AND candidate.queue_disposition = 'QUEUE';
