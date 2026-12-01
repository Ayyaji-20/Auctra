# Flow by situation — ingestion and review scenarios

> **Partly out of date (checked 2026-10-29).** File names predate the refactor, and approval is
> described through the legacy `/submit` + `/decisions` routes; cases with an auction now go through
> the paired approval workspace, and approval proof lives in `approval_signoffs`,
> `retained_approvals` and `review_cases.approval_record`. The intake and observation rules still
> hold, except that there is no early (steward) materialization: only the final approval
> writes catalogue rows. For current behaviour use [`architecture_guide.md`](./architecture_guide.md) §4 and
> [`PAIRED_APPROVAL_FLOW.md`](./PAIRED_APPROVAL_FLOW.md).

> **Rows D4 / D5:** cross-source auto-grouping on ingest is now implemented — a second portal's listing at the same address joins the open case or opens a `CROSS_SOURCE_ENRICHMENT` case (see [`CROSS_SOURCE_PROPERTY_MATCHING.md`](./CROSS_SOURCE_PROPERTY_MATCHING.md)).


Per-situation flow for same-source and cross-source crawls: preconditions, behavior, step flow, code entry points, and outcomes. Use as a spreadsheet source or walkthrough reference.

Suggested **column headers** when exporting to a sheet:


| Column                     | Purpose                                             |
| -------------------------- | --------------------------------------------------- |
| **Scenario**               | One row per situation                               |
| **Handled**                | `Yes` or `No` only                                  |
| **Preconditions**          | Catalogue / case state before this crawl            |
| **How it works**           | What this crawl writes, and what waits for approval |
| **Flow (steps)**           | Numbered pipeline                                   |
| **Code (file → function)** | Where to verify in repo                             |
| **Outcome**                | Candidate + review case + catalogue after ingest    |
| **Proposed solution**      | Only when **No**; else `—`                          |


Overview: `[END_TO_END_FLOW.md](./END_TO_END_FLOW.md)` §3–§5.

## Words used in “How it works”



### Glossary (tables + meaning)


| Word                 | Table / column                                     | Meaning                                                                                                                                                                                                                       |
| -------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Candidate**        | `ingestion_candidates`                             | One row per scraped source record in a batch. Batch accept inserts it with `status = VALID`. FK `batch_id` → `ingestion_batches.id`.                                                                                          |
| **Observation**      | sets `ingestion_candidates.observation_resolution` | After the candidate is `VALID`, `processObservation` looks up `source_listings` by `source_id` + `source_record_id`, then writes the resolution enum on the candidate (and often changes `status`).                           |
| `NEW_UNLINKED`       | `ingestion_candidates.observation_resolution`      | No matching `source_listings` row. Candidate moves to `status = DRAFT` and usually joins a CREATE review case.                                                                                                                |
| `EXISTING_UNCHANGED` | `ingestion_candidates.observation_resolution`      | Matching `source_listings` row; stored `identity_hash` / `content_hash` match incoming `listingHash` / `auctionHash`. Candidate becomes `APPROVED` / `RESOLVED`. No review case. Only `source_listings.last_seen_at` updates. |
| `EXISTING_CHANGED`   | `ingestion_candidates.observation_resolution`      | Matching `source_listings` row, but hash differs. Candidate becomes `DRAFT` and joins an UPDATE review case. Catalogue rows wait for approval.                                                                                |
| **CREATE case**      | `review_cases` (`case_type = CREATE`)              | New open case: `status = OPEN`, `catalogue_action_intent = CREATE`. Candidate links via `ingestion_candidates.review_case_id` → `review_cases.id`. On approval, API inserts `properties`, `source_listings`, and `auctions`.  |
| **UPDATE case**      | `review_cases` (`case_type = UPDATE`)              | Opened when observation is `EXISTING_CHANGED`. Ingest only bumps `source_listings.last_seen_at`. Existing `properties` / `auctions` change on approval. Case may set `canonical_property_id` → `properties.id`.               |
| **Subject key**      | `review_cases.review_subject_key`                  | Stable key so repeat crawls of the same source record share one **OPEN** case. Default: `source:{sourceId}:sr:{sourceRecordId}`.                                                                                              |




### How the tables connect

Ingest path (before approval):

```text
sources
   │
   ├── crawl_runs.source_id
   │      └── ingestion_batches.crawl_run_id
   │             └── ingestion_candidates.batch_id
   │                    │
   │                    ├── review_case_id ──────────► review_cases.id
   │                    │                                 │
   │                    │                                 └── review_subject_key
   │                    │                                       (one OPEN case per subject)
   │                    │
   │                    ├── linked_source_listing_id ► source_listings.id   (optional, after link)
   │                    └── linked_property_id ──────► properties.id        (optional, after link)
   │
   └── source_listings.source_id   (written on approval / materialization)
          │
          ├── property_id ─────────► properties.id
          └── auctions.source_listing_id
                 └── auctions.property_id ──► properties.id
```


| Link                         | From → To                                                 | When it exists                                                                 |
| ---------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Batch → candidate            | `ingestion_candidates.batch_id` → `ingestion_batches.id`  | Always, at batch accept                                                        |
| Candidate → case             | `ingestion_candidates.review_case_id` → `review_cases.id` | After observation opens/reuses a case (`NEW_UNLINKED` / `EXISTING_CHANGED`     |
| Case → property              | `review_cases.canonical_property_id` → `properties.id`    | UPDATE / link flows once a catalogue property is known                         |
| Listing → property           | `source_listings.property_id` → `properties.id`           | After CREATE (or early materialization) writes the catalogue                   |
| Auction → listing + property | `auctions.source_listing_id`, `auctions.property_id`      | Same approval / materialization step as the listing                            |
| Candidate → listing/property | `linked_source_listing_id`, `linked_property_id`          | When observation or approval attaches the candidate to existing catalogue rows |


**Rule of thumb:** scrapers write `ingestion_`* rows. Operators work on `review_cases` (+ candidates). Public catalogue is `properties` / `source_listings` / `auctions`, created or updated only when a case is approved (or steward-materialized), not at batch accept.

---



## Same source (Source 1)



### Row 1 — Property A scraped from Source 1 first time


| Field                      | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Preconditions**          | No `SourceListing` for this `sourceId` + `sourceRecordId`; no `Property` for this record                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **How it works**           | The scraper submits a batch. Each valid record is inserted into `ingestion_candidates` with `status = VALID`. Observation looks up `source_listings` by `sourceId` and `sourceRecordId`, finds no row, and sets `observation_resolution = NEW_UNLINKED` and `status = DRAFT` on the candidate. A CREATE case is inserted in `review_cases` and the candidate’s `review_case_id` is set to it. `properties`, `source_listings`, and `auctions` are written when the case is approved.                                                                   |
| **Flow (steps)**           | 1) `POST /api/v1/ingestion/runs/:id/batches` 2) `acceptIngestionBatch` inserts candidate (`VALID`) 3) `driveUnobservedBatchObservations` 4) `processObservation` 5) `handleFirstObservation` sets `observationResolution=NEW_UNLINKED`, `status=DRAFT` 6) `attachCandidateToReviewCase` opens or joins case (`CREATE`, `catalogueActionIntent=CREATE`, `queueDisposition=QUEUE`)                                                                                                                                                                       |
| **Code (file → function)** | `routes/ingestion/index.ts` → `submitIngestionBatch` · `batchAcceptance.service.ts` → `acceptIngestionBatch` · `observationCoordinator.service.ts` → `driveUnobservedBatchObservations`, `processAcceptedObservation` · `sourceListingObservation.service.ts` → `processObservation`, `handleFirstObservation` · `sourceListingIdentity.service.ts` → `resolveSourceListingByIdentity` · `reviewCaseIngestion.service.ts` → `attachCandidateToReviewCase`, `createOrReuseOpenCase` · `reviewSubjectResolution.service.ts` → `resolvePrimarySubjectKey` |
| **Outcome**                | Candidate: `DRAFT`, `NEW_UNLINKED`, `QUEUE`. Review case: `OPEN`, `CREATE`. No Property/SourceListing/Auction                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |




### Row 2 — Seen again, no data changed (no catalogue / open CREATE case)


| Field                      | Content                                                                                                                                                                                                                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                                                                                  |
| **Preconditions**          | Still no `SourceListing`; OPEN review case for same subject key; same `listingHash` + `auctionHash` as case primary                                                                                                                                                                                                                                  |
| **How it works**           | The next crawl still has no `source_listings` row, so observation sets `NEW_UNLINKED` on a new candidate. The open CREATE case for the same subject key is reused. `listingHash` and `auctionHash` match the primary candidate, so the new candidate becomes `DUPLICATE` and `queue_disposition = HIDDEN_DUPLICATE`. The CREATE case stays as it is. |
| **Flow (steps)**           | 1) Batch accept + observation (first-sight path) 2) `handleFirstObservation` → `NEW_UNLINKED` 3) `attachCandidateToReviewCase` → `lockOpenReviewCaseBySubject` 4) `isDuplicateOfOpenCase` / `isExactObservationDuplicate` true 5) `acknowledgeDuplicateObservation`                                                                                  |
| **Code (file → function)** | Same first-sight ingest chain · `reviewCaseIngestion.service.ts` → `isDuplicateOfOpenCase`, `acknowledgeDuplicateObservation`, `candidateObservationFingerprint`                                                                                                                                                                                      |
| **Outcome**                | New candidate: `status=DUPLICATE`, `queueDisposition=HIDDEN_DUPLICATE`. Open case unchanged; primary stays `QUEUE`                                                                                                                                                                                                                                   |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                                                                                    |




### Row 3 — Seen again, no data changed (`SourceListing` exists)


| Field                      | Content                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                                                                                                                |
| **Preconditions**          | `SourceListing` exists for this `sourceId` + `sourceRecordId` (after approval or early steward materialization); stored hashes match the incoming record                                                                                                                                                                                                                           |
| **How it works**           | A `source_listings` row already exists. Observation compares its hashes with the incoming record. They match, so the candidate is `EXISTING_UNCHANGED`, `status = APPROVED`, and `queue_disposition = RESOLVED`. No review case is opened. Only `source_listings.last_seen_at` is updated. Property and auction are unchanged.                                                     |
| **Flow (steps)**           | 1) Batch accept 2) `resolveSourceListingByIdentity` returns listing 3) `handleLinkedObservation` → `summarizeListingChange` / `hasMeaningfulChange` false 4) `resolveObservationResolution` → `EXISTING_UNCHANGED` 5) candidate `status=APPROVED` 6) `attachCandidateToReviewCase` sets `queueDisposition=RESOLVED`, no case work 7) `updateSourceListingById` → `lastSeenAt` only |
| **Code (file → function)** | `sourceListingObservation.service.ts` → `handleLinkedObservation`, `buildListingUpdate` · `changeTracking.ts` → `summarizeListingChange`, `hasMeaningfulChange` · `reviewCaseIngestion.service.ts` → `attachCandidateToReviewCase` (early return for `EXISTING_UNCHANGED`)                                                                                                         |
| **Outcome**                | Candidate: `APPROVED`, `EXISTING_UNCHANGED`, `RESOLVED`. Listing: `lastSeenAt` updated; hashes unchanged. Property/auction unchanged on ingest                                                                                                                                                                                                                                     |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                                                                                                                  |




### Row 4 — Seen again, auction only changed (no listing yet)


| Field                      | Content                                                                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                 |
| **Preconditions**          | No `SourceListing`; OPEN CREATE case; new `auctionHash` (or same listing hash, different content hash) vs primary                                                                                                                                                   |
| **How it works**           | `auctionHash` changed, and there is still no `source_listings` row, so observation sets `NEW_UNLINKED`. The open CREATE case is reused. The new candidate is `DRAFT` and `QUEUE` on that case. The case stays `CREATE`. Property and auction are still not written. |
| **Flow (steps)**           | 1) Observation → `handleFirstObservation` 2) Hashes differ from primary → not hidden duplicate 3) `attachCandidateToReviewCase` → `QUEUE` on existing case 4) Case type remains `CREATE` from `caseTypeFromResolution(NEW_UNLINKED)`                                |
| **Code (file → function)** | First-sight ingest chain · `reviewCaseIngestion.service.ts` → `attachCandidateToReviewCase`, `updateOpenReviewCaseType` (only if resolution-driven type changes)                                                                                                    |
| **Outcome**                | New candidate `DRAFT`, `QUEUE`; case still `OPEN` CREATE                                                                                                                                                                                                            |
| **Proposed solution**      | — (Product optional: derive UPDATE on open case from hash diff even when `NO_MATCH`—not implemented today)                                                                                                                                                          |




### Row 5 — Seen again, auction only changed (listing exists)


| Field                      | Content                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Preconditions**          | `SourceListing` with stored `contentHash`; incoming `auctionHash` differs                                                                                                                                                                                                                                                                                                                                                   |
| **How it works**           | Observation finds the `source_listings` row and a different `auctionHash`. The candidate is `EXISTING_CHANGED` and `DRAFT`. An UPDATE case is opened and the candidate is attached. Ingest updates `source_listings.last_seen_at` only. Property and auction change on approval.                                                                                                                                            |
| **Flow (steps)**           | 1) `handleLinkedObservation` 2) `contentChanged=true` 3) `EXISTING_CHANGED`, candidate `DRAFT` 4) attach → UPDATE case, `catalogueActionIntent=UPDATE` 5) On final approve: `applyCatalogueDecision` → `LINK_EXISTING` → `findOrCreateAuctionForListing` + `listingUpdateDataFromRecord`                                                                                                                                    |
| **Code (file → function)** | `changeTracking.ts` · `sourceListingObservation.service.ts` → `handleLinkedObservation` · `reviewCaseIngestion.service.ts` → `caseTypeFromResolution`, `catalogueIntentFromResolution` · `reviewCaseDecisionActions.service.ts` → `applyCatalogueDecision` · `candidateApprovalActions.service.ts` → `approveLinkExisting` · `catalogueMaterialization.ts` → `findOrCreateAuctionForListing`, `auctionUpdateDataFromRecord` |
| **Outcome**                | Ingest: UPDATE case, DRAFT candidate. Catalogue: unchanged until `POST …/decisions` APPROVE                                                                                                                                                                                                                                                                                                                                 |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                                                                                                                                                           |




### Row 6 — Seen again, property only changed (no listing yet)


| Field                      | Content                                                                                                                                                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                           |
| **Preconditions**          | No `SourceListing`; OPEN case; `listingHash` changed vs primary                                                                                                                                                                               |
| **How it works**           | `listingHash` changed and there is still no `source_listings` row, so observation sets `NEW_UNLINKED`. A new candidate (`DRAFT`, `QUEUE`) is attached to the existing CREATE case. No UPDATE case is opened, and `properties` is not written. |
| **Flow (steps)**           | Same as auction-only change with no listing yet: observation → `handleFirstObservation` → attach `QUEUE` on existing CREATE case. Difference: scraper sent a new `listingHash` instead of (or as well as focus on) `auctionHash`.             |
| **Code (file → function)** | First-sight attach chain · `reviewCaseIngestion.service.ts` → `attachCandidateToReviewCase`, `updateOpenReviewCaseType` (only if resolution-driven type changes)                                                                              |
| **Outcome**                | DRAFT + QUEUE on OPEN CREATE                                                                                                                                                                                                                  |
| **Proposed solution**      | —                                                                                                                                                                                                                                             |




### Row 7 — Seen again, property only changed (listing exists)


| Field                      | Content                                                                                                                                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                  |
| **Preconditions**          | Listing exists; `identityHash` on listing ≠ incoming `listingHash`                                                                                                                                                                                                                   |
| **How it works**           | Observation finds `source_listings` and a different `listingHash`, so the candidate is `EXISTING_CHANGED`. An UPDATE case is opened and the candidate is queued on it. Ingest sets `source_listings.last_seen_at` only. Approval updates `properties` and the source listing hashes. |
| **Flow (steps)**           | Linked observation → `summarizeListingChange` with `identityChanged=true` → `EXISTING_CHANGED` / `DRAFT` → attach UPDATE case (`catalogueActionIntent=UPDATE`) → on approve: `applyCatalogueDecision` → `LINK_EXISTING` → update property + listing hashes |
| **Code (file → function)** | Linked-change chain (`changeTracking.ts`, `handleLinkedObservation`, attach UPDATE) · `candidateApprovalActions.service.ts` → `updatePropertyById`, `propertyUpdateDataFromRecord`                                                                                                   |
| **Outcome**                | `EXISTING_CHANGED`, UPDATE case; catalogue on approve                                                                                                                                                                                                                                |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                    |




### Row 8 — Seen again, both changed (no listing yet)


| Field                      | Content                                                                                                                                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                   |
| **Preconditions**          | No listing; both hashes differ from open-case primary                                                                                                                                                                                                 |
| **How it works**           | `listingHash` and `auctionHash` both differ, and there is no `source_listings` row. Observation sets `NEW_UNLINKED`. One new candidate (`DRAFT`, `QUEUE`) is attached to the existing CREATE case. No second review case, and no property or auction. |
| **Flow (steps)**           | No listing yet: `handleFirstObservation` → `NEW_UNLINKED` → hashes differ from primary → attach `DRAFT`/`QUEUE` on existing CREATE case                                                                                                              |
| **Code (file → function)** | First-sight attach chain · `reviewCaseIngestion.service.ts` → `attachCandidateToReviewCase`                                                                                                                                                           |
| **Outcome**                | DRAFT + QUEUE, CREATE case                                                                                                                                                                                                                            |
| **Proposed solution**      | —                                                                                                                                                                                                                                                     |




### Row 9 — Seen again, both changed (listing exists)


| Field                      | Content                                                                                                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                       |
| **Preconditions**          | Listing exists; both hashes differ from stored                                                                                                                                                                                            |
| **How it works**           | A `source_listings` row exists and both hashes differ. Observation sets `EXISTING_CHANGED`. One UPDATE case holds the new candidate. Ingest sets `last_seen_at` only. Approval updates the property, the source listing, and the auction. |
| **Flow (steps)**           | Linked observation → `identityChanged=true` and `contentChanged=true` → `EXISTING_CHANGED` → attach UPDATE case → on approve update property, listing, and auction                                                                           |
| **Code (file → function)** | Linked-change chain · `changeTracking.ts` · `handleLinkedObservation` · attach UPDATE · approve `LINK_EXISTING` / materialization helpers                                                                                                  |
| **Outcome**                | UPDATE case; materialize on approve                                                                                                                                                                                                       |
| **Proposed solution**      | —                                                                                                                                                                                                                                         |




### Row 10 — In approval, next crawl no change


| Field                      | Content                                                                                                                                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                   |
| **Preconditions**          | Case `OPEN`; candidate may be `DRAFT` or `PENDING_APPROVAL`; listing may or may not exist (early materialization)                                                                                                                                     |
| **How it works**           | `listingHash` and `auctionHash` both differ, and there is no `source_listings` row. Observation sets `NEW_UNLINKED`. One new candidate (`DRAFT`, `QUEUE`) is attached to the existing CREATE case. No second review case, and no property or auction. |
| **Flow (steps)**           | `resolveSourceListingByIdentity` → no listing: same as open CREATE + unchanged hashes (hidden duplicate); listing exists: same as linked unchanged (`EXISTING_UNCHANGED` / `RESOLVED`)                                                              |
| **Code (file → function)** | Duplicate / unchanged paths · optional early catalogue: `reviewCaseApprovalActions.service.ts` → `materializeStewardDraftIfComplete` · `reviewCaseDecisionActions.service.ts` → `materializeOpenReviewCaseDraft`                                     |
| **Outcome**                | Hidden dup OR `EXISTING_UNCHANGED` / `RESOLVED`                                                                                                                                                                                                       |
| **Proposed solution**      | —                                                                                                                                                                                                                                                     |




### Row 11 — In approval, auction / property / both changed


| Field                      | Content                                                                                                                                                                                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                                   |
| **Preconditions**          | OPEN case in approval; changed payload on crawl                                                                                                                                                                                                                                                       |
| **How it works**           | No `source_listings` row: observation sets `NEW_UNLINKED` and a new `DRAFT` candidate is queued on the existing CREATE case. A source listing exists and the hashes differ: observation sets `EXISTING_CHANGED` and an UPDATE case is opened. Property and auction change on approval, not on ingest. |
| **Flow (steps)**           | No listing → queue new `DRAFT` on existing CREATE (`NEW_UNLINKED`). With listing → `EXISTING_CHANGED` and open/queue UPDATE case                                                                                                                      |
| **Code (file → function)** | No-listing change attach + linked-change UPDATE paths · materialization helpers above                                                                                                                                                                 |
| **Outcome**                | New contribution or UPDATE case; catalogue only on approve                                                                                                                                                                                                                                            |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                                     |




### Row 12 — Approved not published (`Property.status=DRAFT`), crawl unchanged / auction / property / both changed


| Field                      | Content                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                                                                      |
| **Preconditions**          | Case approved (or materialized); `Property` DRAFT; `SourceListing` ACTIVE; not published                                                                                                                                                                                                                                                 |
| **How it works**           | Observation does not read `properties.status`. With a source listing, an unchanged crawl follows the linked unchanged path (`EXISTING_UNCHANGED`, `last_seen_at` only). A changed crawl follows the linked changed path (UPDATE case; property and auction change on approval). Publish is a separate step that sets `properties.status = ACTIVE`. |
| **Flow (steps)**           | Unchanged → linked unchanged path. Auction / property / both changed → linked UPDATE path for that hash diff                                                                                                                                                                                                                                                            |
| **Code (file → function)** | `sourceListingObservation.service.ts` (no `Property.status` check) · publish separate: `propertyLifecycle.service.ts`, `routes/operations/publications.ts`                                                                                                                                                                                                              |
| **Outcome**                | Ingest outcomes as linked unchanged or UPDATE; public remains non-ACTIVE until publication                                                                                                                                                                                                                                                                              |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                                                                        |




### Row 13 — Published (`Property.status=ACTIVE`), crawl unchanged / auction / property / both changed


| Field                      | Content                                                                                                                                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                  |
| **Preconditions**          | Published property; listing linked                                                                                                                                                                                   |
| **How it works**           | Same as approved-not-published. Observation does not read `properties.status = ACTIVE`. A hash change opens an UPDATE case and queues a `DRAFT` candidate. The published property stays as last approved until approval and publish. |
| **Flow (steps)**           | Ingest: linked unchanged or linked UPDATE by hash type. After approve: `candidateApprovalActions` · public list reads Postgres directly (no search index)                                                       |
| **Code (file → function)** | Observation chain · `operationsReviewCaseDecision.service.ts` · `docs/PUBLICATION.md` publish route                                                                                      |
| **Outcome**                | Ingest: RESOLVED or UPDATE case. Public UX updates after approval + publish pipeline, not on scrape alone                                                                                                            |
| **Proposed solution**      | —                                                                                                                                                                                                                    |


---



## Different source (Source 2 vs Source 1, same Property A)



### Row D1 — S1 seen; S2 first fetch (any payload vs S1)


| Field                      | Content                                                                                                                                                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                                                                   |
| **Preconditions**          | S1 may or may not have catalogue; S2 has no `SourceListing` yet                                                                                                                                                                                                                       |
| **How it works**           | Source 2 has its own `sourceId`. Observation looks up `source_listings` for Source 2, finds no row, and sets `NEW_UNLINKED` on Source 2’s candidate. A CREATE case is inserted with subject key `source:{S2}:sr:{sourceRecordId}`. Source 1’s review case and property are unchanged. |
| **Flow (steps)**           | S2 batch → observation → `handleFirstObservation` → attach CREATE case (independent of S1)                                                                                                                                                                                            |
| **Code (file → function)** | First-sight ingest chain with S2 `sourceId` · `reviewSubjectResolution.service.ts` → `sourceIdentitySubjectKey`                                                                                                                                       |
| **Outcome**                | S2 candidate DRAFT/QUEUE; S1 case unchanged                                                                                                                                                                                                                                           |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                                     |




### Row D2 — S2 first fetch while S1 in approval


| Field                      | Content                                                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Handled**                | Yes                                                                                                                                                                                                                                                                      |
| **Preconditions**          | S1 OPEN case; S2 first sight                                                                                                                                                                                                                                             |
| **How it works**           | Same as D1: a CREATE case for Source 2, and Source 1’s open case stays as it is. The case can show `hasPossibleDuplicate` and `possibleMatches` from the address fingerprint. That does not merge the review cases or write a property. Merge or link happens in review. |
| **Flow (steps)**           | D1 + ES sync `reviewCaseDuplicateFlag.ts` on case index · detail `findPossiblePropertyMatches`                                                                                                                                                                           |
| **Code (file → function)** | `propertyFingerprint.service.ts` → `findPossiblePropertyMatches` · `operationsReviewCaseDetail.service.ts` · `reviewCaseSearchSync.ts`                                                                                                                                   |
| **Outcome**                | Two OPEN CREATE cases possible; hint flags only                                                                                                                                                                                                                          |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                        |




### Row D3 — S2 first fetch while S1 approved (DRAFT) or published


| Field                      | Content                                                                                                                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                    |
| **Preconditions**          | S1 Property exists; S2 still no listing                                                                                                                                                                                |
| **How it works**           | Ingest matches D1: `NEW_UNLINKED` and a CREATE case for Source 2. The case is not attached to Source 1’s property. On approve, the approver can pass `propertyId` so Source 2’s source listing links to that property. |
| **Flow (steps)**           | D1 → steward review → `POST …/decisions` with optional `propertyId` → `LINK_EXISTING`                                                                                                                                  |
| **Code (file → function)** | `reviewCaseDecisionActions.service.ts` → `applyCatalogueDecision` · `candidateApprovalActions.service.ts` → `approveLinkExisting`, `materializeSourceListingForProperty`                                               |
| **Outcome**                | After approve: one Property, two SourceListings possible                                                                                                                                                               |
| **Proposed solution**      | —                                                                                                                                                                                                                      |




### Row D4 — Expectation: ingest auto-attaches S2 to S1 Property


| Field                      | Content                                                                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | No                                                                                                                                                                                                                                                            |
| **Preconditions**          | Any                                                                                                                                                                                                                                                           |
| **How it works**           | Ingest does not attach Source 2 to Source 1’s property. Observation looks up `source_listings` for the batch `sourceId` only. The same address does not create one property or one review case for both sources. Link is approve with `propertyId`, or merge. |
| **Flow (steps)**           | N/A at ingest                                                                                                                                                                                                                                                 |
| **Code (file → function)** | Lookup limited to `resolveSourceListingByIdentity(sourceId=S2, …)`                                                                                                                                                                                            |
| **Outcome**                | Always separate first sight unless ops acts                                                                                                                                                                                                                   |
| **Proposed solution**      | Approve with `propertyId` + `LINK_EXISTING`; or `POST /reviewCases/:id/merge`; or new ingest rule + product sign-off                                                                                                                                          |




### Row D5 — Expectation: one open case for both sources without merge


| Field                      | Content                                                                                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Handled**                | No                                                                                                                                                                                                                                                                                         |
| **Preconditions**          | Two sources, distinct `sourceRecordId`s                                                                                                                                                                                                                                                    |
| **How it works**           | Each source has its own subject key, so two CREATE cases are inserted. Observation does not combine them. If both records omit `sourceRecordId` and share an address fingerprint, the keys can match, and a property is still not written. `CROSS_SOURCE_ENRICHMENT` is set only by merge. |
| **Flow (steps)**           | Normal: two cases · Merge: `mergeReviewCases`                                                                                                                                                                                                                                              |
| **Code (file → function)** | `reviewSubjectResolution.service.ts` → `resolvePrimarySubjectKey` · `operationsReviewCaseMerge.service.ts` → `mergeReviewCases`                                                                                                                                                            |
| **Outcome**                | Two cases unless merged                                                                                                                                                                                                                                                                    |
| **Proposed solution**      | Require stable `sourceRecordId` on scrapers; use merge; or implement cross-source attach with `crossSource: true` (not used today)                                                                                                                                                         |




### Row D6 — S2 repeat crawl after S2 listing approved and linked to same Property


| Field                      | Content                                                                                                                                                                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes                                                                                                                                                                                                                                          |
| **Preconditions**          | S2 `SourceListing` linked to shared `Property`                                                                                                                                                                                               |
| **How it works**           | Source 2 has its own `source_listings` row on the shared property. Observation compares that row’s hashes the same way as any linked listing: unchanged → no review case, `last_seen_at` only; changed → UPDATE case for Source 2. |
| **Flow (steps)**           | `handleLinkedObservation` for S2 identity                                                                                                                                                                                                    |
| **Code (file → function)** | `sourceListingIdentity.service.ts` + `handleLinkedObservation`                                                                                                                                                                               |
| **Outcome**                | Per S2 hash diff: RESOLVED or UPDATE                                                                                                                                                                                                         |
| **Proposed solution**      | —                                                                                                                                                                                                                                            |




### Row D7 — S2 repeat crawl before S2 ever approved


| Field                      | Content                                                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Handled**                | Yes                                                                                                                                                                                                                                                          |
| **Preconditions**          | No S2 listing                                                                                                                                                                                                                                                |
| **How it works**           | No Source 2 `source_listings` row, so a repeat crawl stays `NEW_UNLINKED` on Source 2’s CREATE case. Matching hashes: the new candidate is `DUPLICATE`. A changed hash: the candidate stays `DRAFT` and `QUEUE` on that review case. No property is written. |
| **Flow (steps)**           | No S2 listing: unchanged hashes → hidden duplicate on S2 CREATE; changed hashes → `DRAFT`/`QUEUE` on that CREATE case                                                                                                                                |
| **Code (file → function)** | First-sight + open-case duplicate/change attach for S2                                                                                                                                                                                               |
| **Outcome**                | DUPLICATE or DRAFT on S2 case                                                                                                                                                                                                                                |
| **Proposed solution**      | —                                                                                                                                                                                                                                                            |




### Row D8 — Cross-source: first S2 ingest with no change / auction / property / both vs S1


| Field                      | Content                                                                                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handled**                | Yes (for ingest + separate case)                                                                                                                                                                                                                                            |
| **Preconditions**          | First S2 sight each time                                                                                                                                                                                                                                                    |
| **How it works**           | Observation does not compare Source 2 with Source 1. The first Source 2 record looks up Source 2’s `source_listings`, finds none, sets `NEW_UNLINKED`, and inserts a CREATE case. A match or a difference versus Source 1 does not link the review cases or the properties. |
| **Flow (steps)**           | D1 for all four payload variants                                                                                                                                                                                                                                            |
| **Code (file → function)** | D1                                                                                                                                                                                                                                                                          |
| **Outcome**                | CREATE case per source until linked                                                                                                                                                                                                                                         |
| **Proposed solution**      | —                                                                                                                                                                                                                                                                           |


---



## Quick reference — observation resolution

Resolution is `ingestion_candidates.observation_resolution`. Case type is `review_cases.case_type`. `—` means no review case is opened.


| If…                              | Then resolution      | Case type    | Candidate after observe                   |
| -------------------------------- | -------------------- | ------------ | ----------------------------------------- |
| No SourceListing                 | `NEW_UNLINKED`       | CREATE       | DRAFT + QUEUE (or DUPLICATE if exact dup) |
| Listing + same hashes            | `EXISTING_UNCHANGED` | —            | APPROVED + RESOLVED                       |
| Listing + diff hashes            | `EXISTING_CHANGED`   | UPDATE       | DRAFT + QUEUE                             |
| Listing was archived, seen again | `REACTIVATED`        | REACTIVATION | DRAFT + QUEUE                             |
| Other source, first time         | `NEW_UNLINKED`       | CREATE       | DRAFT + QUEUE                             |


**HTTP entry:** `POST /api/v1/ingestion/runs/:crawlRunId/batches`  
**Ops entry:** `GET/POST /api/v1/operations/reviewCases…`