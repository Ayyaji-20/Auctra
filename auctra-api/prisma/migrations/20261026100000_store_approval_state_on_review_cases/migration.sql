ALTER TABLE "review_cases" ADD COLUMN "approval_state" JSONB;

-- Preserve scoped evidence IDs so existing sign-off and publication audits still match.
UPDATE "review_cases" c
SET "approval_state" = jsonb_build_object('version', 1, 'subjects', migrated.subjects)
FROM (
 SELECT review_case_id, jsonb_agg(jsonb_build_object(
  'id', id, 'reviewCaseId', review_case_id, 'cycle', cycle,
  'kind', kind, 'subjectKey', subject_key, 'status', status,
  'revision', revision, 'snapshotData', snapshot_data, 'contentHash', content_hash,
  'createdAt', created_at, 'updatedAt', updated_at
 ) ORDER BY cycle, kind) AS subjects
 FROM "review_case_subjects" GROUP BY review_case_id
) migrated
WHERE c.id = migrated.review_case_id AND c.approval_state IS NULL;

ALTER TABLE "review_cases" ADD CONSTRAINT "review_cases_approval_state_object"
CHECK (approval_state IS NULL OR (
 jsonb_typeof(approval_state) = 'object' AND
 approval_state ?& ARRAY['version', 'subjects'] AND
 approval_state->'version' = '1'::jsonb AND
 jsonb_typeof(approval_state->'subjects') = 'array'
));

-- The former table is retained as an archive; application reads and writes use review_cases.
