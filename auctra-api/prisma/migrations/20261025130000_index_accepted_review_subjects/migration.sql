CREATE INDEX "review_case_subjects_accepted_content_idx"
ON "review_case_subjects" ("subject_key", "kind", "content_hash", "created_at" DESC, "id" DESC)
WHERE "status" = 'APPROVED';
