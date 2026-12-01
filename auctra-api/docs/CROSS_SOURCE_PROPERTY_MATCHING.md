# Cross-source property matching

Ingest observes and stages evidence. Review decides. Approval writes the catalogue. Publish exposes it. The address fingerprint is a matching hint, not the property's identity.

## Lookup order

1. Same portal. Look up `source_listings` by `(sourceId, sourceRecordId)` when the portal sends a stable id, or `(sourceId, fallbackIdentityHash)` when it does not. `sourcePropertyId` is stored and is never a lookup key. A hit does not run the address hash. Unchanged content stamps `lastSeenAt`. Changed content follows the linked update path. A listing that had gone away and comes back is a reactivation.

2. Same portal before a listing exists. Look up the open review case for `source:{sourceId}:sr:{sourceRecordId}` or `source:{sourceId}:fp:{fallback}`. Unchanged content stamps `observedAt` on the live candidate. Changed content replaces that candidate's raw data, normalized data, hashes, and `observedAt`, and clears `correctedData` and `fieldSelections`. There is no second QUEUE row.

3. Different source web. This runs only when lookup 1 and lookup 2 miss. The key is `propertyFingerprint`: `sha256(v2 | normalized line | canonical city | canonical state)`. A blank city, or a line that is too short to identify a property, skips the hash. The column is indexed and not unique. Ingest reads `WHERE property_fingerprint = $hash LIMIT 2`. An exact key which `compareProfiles` blocks opens a new case instead of joining. The scoring rules are in [DUPLICATE_MATCHING.md](DUPLICATE_MATCHING.md).

No city skips this hash and follows CREATE. That does not prove the property is new.

- `kind` `none`: CREATE. `review_cases.hasPossibleDuplicate` stays false until search sync finds a scored hint.
- `kind` `one`: `review_cases.hasPossibleDuplicate` is true. If an open `review_cases` row already has that `propertyFingerprint`, add this source web as another `QUEUE` candidate on that row. Otherwise create `CROSS_SOURCE_ENRICHMENT` with `canonicalPropertyId`. Do not write the catalogue property or this source web's `source_listings` row until approval. A blocked comparison does not take this path.
- `kind` `many`: CREATE and set `review_cases.hasPossibleDuplicate` true. Nobody picks a property.
- `kind` `skip`: CREATE. `review_cases.hasPossibleDuplicate` stays false until search sync finds a scored hint.

`hasPossibleDuplicate` is the grouping result stored on `review_cases` and copied into `operations_review`. It is true for `kind` `one` and `kind` `many`. Search sync also sets it after the write when it finds a likely or possible scored hint, without joining the case. The hint list is in [DUPLICATE_MATCHING.md](DUPLICATE_MATCHING.md).

Case creation takes the open-review-case lock, and the fingerprint lookup locks a `property_fingerprint_locks` row, so two scrapers cannot open two cases for the same house.

## Approval

A case is in approval when `submittedForApprovalAt` is set or the current cycle still has a PENDING, BLOCKED, or APPROVED step. Candidate status alone is not that check.

A content change, or a new portal, during approval cancels the current cycle, clears `submittedForApprovalAt`, returns live candidates to DRAFT, and sets `recrawlReset`. An unchanged recrawl only stamps `observedAt` and leaves the cycle alone. Resubmit sets `recrawlReset` back to false.

## Field diff

Each queued portal is a column. Saving `fieldSelections` builds Auctra's one property:

- `{ "__choice": "source", "sourceId": "<portal>" }` takes that portal's value.
- `{ "__choice": "ignore" }` leaves the field out of the merged draft. An existing Auctra value stays.
- A typed literal wins over every source.
- `{ "__choice": "catalogue" }` keeps Auctra's value. `{ "__choice": "incoming" }` works only when the incoming values agree.

Approval materializes `mergedDraft`. Publish sets the property ACTIVE. Ingest never writes the merged result.

## Search

`operations_review` is replaced by review case id when a case opens, a portal is revised, a field is saved, or approval is reset. The public list reads Postgres, so a live property shows its new content as soon as approval writes it; a draft property is not listed until publish.
