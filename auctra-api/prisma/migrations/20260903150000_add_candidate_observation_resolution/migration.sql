CREATE TYPE "observation_resolution" AS ENUM (
    'NEW_UNLINKED',
    'NEW_BOOTSTRAPPED',
    'EXISTING_UNCHANGED',
    'EXISTING_CHANGED',
    'REACTIVATED'
);

ALTER TABLE "ingestion_candidates"
ADD COLUMN "observation_resolution" "observation_resolution";

CREATE INDEX "ingestion_candidates_observation_resolution_observed_at_idx"
ON "ingestion_candidates"("observation_resolution", "observed_at" DESC);

UPDATE "ingestion_candidates" ic
SET "observation_resolution" = derived.resolution::"observation_resolution"
FROM (
    SELECT
        ic2.id,
        COALESCE(
            candidate_audit.resolution,
            listing_audit.resolution,
            CASE
                WHEN ic2.linked_source_listing_id IS NULL THEN 'NEW_UNLINKED'
                WHEN ic2.status = 'APPROVED' THEN 'EXISTING_UNCHANGED'
                WHEN ic2.status = 'PENDING_REVIEW'
                    AND ic2.identity_hash IS NOT NULL
                    AND ic2.content_hash IS NOT NULL
                    AND sl.identity_hash = ic2.identity_hash
                    AND sl.content_hash = ic2.content_hash THEN 'NEW_BOOTSTRAPPED'
                ELSE NULL
            END
        ) AS resolution
    FROM "ingestion_candidates" ic2
    LEFT JOIN "source_listings" sl ON sl.id = ic2.linked_source_listing_id
    LEFT JOIN LATERAL (
        SELECT ae.after_data->>'resolution' AS resolution
        FROM "audit_events" ae
        WHERE ae.target_type = 'ingestion_candidate'
            AND ae.target_id = ic2.id
            AND ae.action IN (
                'CANDIDATE_OBSERVED',
                'CANDIDATE_AUTO_ACKNOWLEDGED',
                'SOURCE_LISTING_OBSERVATION_CHANGED'
            )
        ORDER BY ae.created_at DESC
        LIMIT 1
    ) candidate_audit ON true
    LEFT JOIN LATERAL (
        SELECT ae.after_data->>'resolution' AS resolution
        FROM "audit_events" ae
        WHERE ae.target_type = 'source_listing'
            AND ae.target_id = ic2.linked_source_listing_id
            AND ae.action IN (
                'SOURCE_LISTING_OBSERVATION_CHANGED',
                'SOURCE_LISTING_REACTIVATED'
            )
        ORDER BY ae.created_at DESC
        LIMIT 1
    ) listing_audit ON true
) derived
WHERE ic.id = derived.id
    AND derived.resolution IS NOT NULL;
