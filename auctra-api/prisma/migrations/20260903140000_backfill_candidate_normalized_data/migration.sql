-- Backfill normalized_data from raw_data for candidates ingested before full normalization.
UPDATE ingestion_candidates ic
SET normalized_data = COALESCE(ic.normalized_data, '{}'::jsonb) || patch.merged
FROM (
  SELECT
    id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'identity',
        CASE
          WHEN NOT COALESCE(normalized_data, '{}'::jsonb) ? 'identity'
            AND raw_data ? 'identity'
          THEN raw_data->'identity'
        END,
        'hashes',
        CASE
          WHEN NOT COALESCE(normalized_data, '{}'::jsonb) ? 'hashes'
            AND raw_data ? 'hashes'
          THEN raw_data->'hashes'
        END,
        'property',
        CASE
          WHEN NOT COALESCE(normalized_data, '{}'::jsonb) ? 'property'
            AND raw_data ? 'property'
          THEN raw_data->'property'
        END,
        'auction',
        CASE
          WHEN NOT COALESCE(normalized_data, '{}'::jsonb) ? 'auction'
            AND raw_data ? 'auction'
          THEN raw_data->'auction'
        END,
        'documents',
        CASE
          WHEN NOT COALESCE(normalized_data, '{}'::jsonb) ? 'documents'
            AND raw_data ? 'documents'
          THEN COALESCE(raw_data->'documents', '[]'::jsonb)
        END,
        'sourcePropertyId',
        CASE
          WHEN NOT COALESCE(normalized_data, '{}'::jsonb) ? 'sourcePropertyId'
            AND raw_data ? 'sourcePropertyId'
          THEN raw_data->'sourcePropertyId'
        END
      )
    ) AS merged
  FROM ingestion_candidates
  WHERE raw_data IS NOT NULL
) AS patch
WHERE ic.id = patch.id
  AND patch.merged <> '{}'::jsonb;
