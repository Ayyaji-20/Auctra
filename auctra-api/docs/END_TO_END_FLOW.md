# Auctra flow: scrape to public newsletter

> **Partly out of date (checked 2026-10-29).** File names predate the refactor, and approval is
> described through the legacy `/submit` + `/decisions` routes; cases with an auction now go through
> the paired approval workspace, and approval proof lives in `approval_signoffs`,
> `retained_approvals` and `review_cases.approval_record`. The intake and observation rules still
> hold. For current behaviour use [`architecture_guide.md`](./architecture_guide.md) §4 and
> [`PAIRED_APPROVAL_FLOW.md`](./PAIRED_APPROVAL_FLOW.md).


A detailed map of how a listing moves through the API: routes, observation rules, scenario coverage, enums, and code paths. Postgres is the source of truth. Elasticsearch is a rebuildable copy.

## Table of contents

1. [Reading guide](#0-reading-guide)
2. [End-to-end diagram](#1-end-to-end-diagram)
3. [Ingestion HTTP and batch pipeline](#2-ingestion-http-and-batch-pipeline)
4. [Observation decision model](#3-observation-decision-model)
5. [Review attach and subject keys](#4-review-attach-and-subject-keys)
6. [Scenario coverage matrices](#5-scenario-coverage-matrices)
7. [Operations HTTP, review queue, and approval](#6-operations-http-review-queue-and-approval)
8. [Enum reference](#7-enum-reference)
9. [Enum relationships](#8-enum-relationships)
10. [Code map (quick lookup)](#9-code-map-quick-lookup)
11. [Catalogue and publish](#10-catalogue-and-publish)
12. [Public search](#11-public-search)
13. [Newsletter](#12-newsletter)
14. [What the admin UI should call](#13-what-the-admin-ui-should-call)
15. [Related docs](#14-related-docs)

---



## 0. Reading guide

**Three gates** (do not conflate them):

1. **Batch accept** — record stored as ingestion candidate (`VALID` / `INVALID`).
2. **Approval** — stewards and approvers materialize or update catalogue rows (`Property`, `SourceListing`, `Auction`).
3. **Publish** — operator sets `Property.status = ACTIVE` for public site and search.

**Identity on scrape:**

- **Same ad from one portal again** → match `SourceListing` for that `sourceId` + source record id (or fallback fingerprint within that source).
- **Same physical asset as another listing** → address fingerprint hints (`possibleMatches`); linking is **human** (approve with `propertyId`, or merge cases).

**Change detection on scrape:** scraper sends `hashes.listingHash` (listing/identity payload) and `hashes.auctionHash` (auction payload). After a listing exists, ingest compares incoming hashes to **stored** `SourceListing.identityHash` / `contentHash` (last **approval** snapshot). Ingest does **not** read `Property.status` (DRAFT vs ACTIVE).

Record field tables and BaankNet examples: `[SCRAPER_TO_PUBLIC_FLOW.md](./SCRAPER_TO_PUBLIC_FLOW.md)`.

---



## 1. End-to-end diagram

```mermaid
flowchart TD
  scrape[Scraper batch] --> candidate[Ingestion candidate]
  candidate --> review[Open review case]
  review --> esQueue[ES operations_review]
  review --> steward{Steward decision}
  steward -->|Reject while DRAFT| rejected[Case REJECTED]
  steward -->|Submit| approval[PENDING_APPROVAL]
  approval -->|Every level approved| approved[Case APPROVED]
  approved --> draftCat[Property and auction DRAFT]
  draftCat --> publish[Publisher sets ACTIVE]
  publish --> publicApi[GET /public/properties, Postgres]
  publish --> newsletter[Newsletter worker]
  newsletter --> email[One email per subscriber]
```





### Observation branch (after batch accept)

```mermaid
flowchart TD
  batch[POST batches accepted] --> valid[Candidate status VALID]
  valid --> obs[driveUnobservedBatchObservations]
  obs --> lookup[resolveSourceListingByIdentity]
  lookup -->|no row| first[NEW_UNLINKED handleFirstObservation]
  lookup -->|row found| linked[handleLinkedObservation]
  linked --> cmp{listingHash and auctionHash vs listing}
  cmp -->|match| unchanged[EXISTING_UNCHANGED]
  cmp -->|differ| changed[EXISTING_CHANGED]
  linked --> arch{listing ARCHIVED or STALE?}
  arch -->|yes| react[REACTIVATED]
  first --> attach[attachCandidateToReviewCase]
  unchanged --> attach
  changed --> attach
  react --> attach
```



---



## 2. Ingestion HTTP and batch pipeline

Base path: `/api/v1/ingestion`. Routes: `src/routes/ingestion/index.ts`, assets: `src/routes/ingestion/assets.ts`.


| Step            | Method and path                                  | Role                             |
| --------------- | ------------------------------------------------ | -------------------------------- |
| Config          | `GET /me`                                        | Scraper schedule and identity    |
| Start run       | `POST /runs`                                     | `startCrawlRun` — run `STARTED`  |
| Submit batch    | `POST /runs/:crawlRunId/batches`                 | Main pipeline (below)            |
| Complete / fail | `POST /runs/:id/complete`, `POST /runs/:id/fail` | Close run                        |
| Assets          | `POST /assets/uploadUrl`, `/complete`, `/lookup` | S3 uploads referenced in records |


**Batch submit chain:**

1. `parseBatchRequest` — `src/modules/ingestion/contracts/v1/batch.ts` (envelope, duplicate `recordKey` in batch, per-row `VALID`/`INVALID`).
2. `submitIngestionBatch` — `src/modules/ingestion/batch.service.ts` (idempotency, sequence, replay).
3. `acceptValidatedIngestionBatch` — asset ref validation — `batchAcceptValidated.service.ts`.
4. `acceptIngestionBatch` — TX: batch + candidates, run counters — `batchAcceptance.service.ts`. Initial candidate `status` is `VALID` or `INVALID` (`batchCandidate.ts`), not `DRAFT`.
5. After commit: `driveUnobservedBatchObservations` — `observationCoordinator.service.ts` (only rows still `VALID`).

**Idempotency:** `Idempotency-Key` header + `canonicalRequestHash` on body. Completed replays return stored response and still run observation for any unobserved `VALID` rows.

---



## 3. Observation decision model

**Why** `SourceListing`**, not** `Property`**, on ingest**

- First scrape: no `Property` and no `SourceListing` until human approval (or early steward materialization mid-approval).
- One `Property` can have many `SourceListing` rows (one per source). Ingest matches **per source** ad identity.

**Lookup:** `resolveSourceListingByIdentity` in `src/modules/catalogue/sourceListingIdentity.service.ts` (`sourceId` + `sourceRecordId` or fallback fingerprint).

**Resolution:** `processObservation` in `src/modules/catalogue/sourceListingObservation.service.ts`.


| Resolution           | When                                                | Candidate status after observe | Catalogue on scrape                                        |
| -------------------- | --------------------------------------------------- | ------------------------------ | ---------------------------------------------------------- |
| `NEW_UNLINKED`       | No listing for this source                          | `DRAFT`                        | None                                                       |
| `EXISTING_UNCHANGED` | Linked; hashes match stored listing                 | `APPROVED`                     | `lastSeenAt` only                                          |
| `EXISTING_CHANGED`   | Linked; `listingHash` and/or `auctionHash` differ   | `DRAFT`                        | `lastSeenAt` only; listing hashes unchanged until approval |
| `REACTIVATED`        | Linked; listing was `ARCHIVED` or `STALE_CANDIDATE` | `DRAFT`                        | Listing status not flipped on scrape (staged)              |


**Hash diff:** `src/modules/catalogue/changeTracking.ts` — `identityChanged` ← `listingHash`; `contentChanged` ← `auctionHash`.

**Catalogue writes on approval:** `candidateApprovalActions.service.ts` + `catalogueMaterialization.ts` (`findOrCreateAuctionForListing` updates or creates auction with property + listing in one decision).

---



## 4. Review attach and subject keys

After observation (except `EXISTING_UNCHANGED` auto-ack path): `attachCandidateToReviewCase` in `src/modules/operations/reviewCaseIngestion.service.ts`.

**Subject key** (`resolvePrimarySubjectKey` in `reviewSubjectResolution.service.ts`):

1. If candidate linked to property: `property:{propertyId}`
2. Else: `source:{sourceId}:sr:{sourceRecordId}` (or `fp:{fallback}`)
3. Else: address fingerprint `fp:{sha256}`

**Case type and catalogue intent** from resolution (`caseTypeFromResolution`, `catalogueIntentFromResolution`):


| Resolution                         | ReviewCaseType   | CatalogueActionIntent |
| ---------------------------------- | ---------------- | --------------------- |
| `NEW_UNLINKED`, `NEW_BOOTSTRAPPED` | `CREATE`         | `CREATE`              |
| `EXISTING_CHANGED`                 | `UPDATE`         | `UPDATE`              |
| `REACTIVATED`                      | `REACTIVATION`   | `UPDATE`              |
| `EXISTING_UNCHANGED`               | (no attach work) | `NO_CHANGE`           |


`CROSS_SOURCE_ENRICHMENT`**:** set on ingest when a new listing's address fingerprint matches exactly one existing property or open case, and on `POST /reviewCases/:id/merge`.

**Cross-source ingest:** a first observation from another portal is grouped by property address fingerprint (`reviewCases/intake/crossSourceMatch.service.ts`): one open case for that house → the listing joins it; one property without an open case → a `CROSS_SOURCE_ENRICHMENT` case linked to it; several matches → its own case with `hasPossibleDuplicate`. Ops can still merge or separate cases manually.

### Three different duplicate checks

1. **Possible catalogue duplicate** — address fingerprint vs other `DRAFT`/`ACTIVE` properties (`propertyFingerprint.service.ts`, ES `hasPossibleDuplicate`, detail `possibleMatches`).
2. **Exact observation duplicate** — same open case + same `listingHash` + `auctionHash` as primary → `DUPLICATE` + `HIDDEN_DUPLICATE`.
3. **Manual merge** — moves candidates to target; target `CROSS_SOURCE_ENRICHMENT`; source `SUPERSEDED`.



### Open work uses three fields (do not collapse)

On purpose: `candidate.status` (`DRAFT`), `queueDisposition` (`QUEUE`), `reviewCase.status` (`OPEN`) are separate machines (`reviewCaseIngestion.service.ts` comment).

---



## 5. Scenario coverage matrices

**Flow by situation** (preconditions, behavior, step flow, file → function per row): [`SCENARIO_FLOW_BY_SITUATION.md`](./SCENARIO_FLOW_BY_SITUATION.md).

**Handled** = **Yes** or **No** only. **Proposed solution** only when **No**.

**Legend for same-source rows:**

- **(A)** No `SourceListing` yet (typical before first approval).
- **(B)** `SourceListing` exists (after approval or early steward materialization via `materializeOpenReviewCaseDraft`).

Ingest **does not** branch on `Property.status` (DRAFT vs ACTIVE). Rows for “approved not published” vs “published” with **(B)** are the same unless product requires otherwise (none documented as **No** today).

### Same source (Source 1)


| Scenario                                    | Handled | How                                                               | Code flow                                                   | Proposed solution |
| ------------------------------------------- | ------- | ----------------------------------------------------------------- | ----------------------------------------------------------- | ----------------- |
| Property A scraped from Source 1 first time | Yes     | `NEW_UNLINKED`; `DRAFT`; OPEN CREATE; no Property                 | `handleFirstObservation` → `attachCandidateToReviewCase`    | —                 |
| Seen again, no data changed **(A)**         | Yes     | `NEW_UNLINKED`; same hashes → `HIDDEN_DUPLICATE`                  | `isDuplicateOfOpenCase` → `acknowledgeDuplicateObservation` | —                 |
| Seen again, no data changed **(B)**         | Yes     | `EXISTING_UNCHANGED`; `APPROVED`; `RESOLVED`                      | `handleLinkedObservation` → attach early return             | —                 |
| Seen again, auction only changed **(A)**    | Yes     | Same-portal revision: newer data replaces the queued candidate (approval cycle reset if running) | `reviewCases/intake/portalRevision.ts` | —                 |
| Seen again, auction only changed **(B)**    | Yes     | `EXISTING_CHANGED`; UPDATE case; catalogue on approve             | `contentChanged` → approval `LINK_EXISTING`                 | —                 |
| Seen again, property only changed **(A)**   | Yes     | New queued candidate on CREATE case                               | `handleFirstObservation` + attach                           | —                 |
| Seen again, property only changed **(B)**   | Yes     | `EXISTING_CHANGED` via `identityChanged`                          | Linked observation + approve                                | —                 |
| Seen again, both changed **(A)**            | Yes     | New queued candidate                                              | `handleFirstObservation` + attach                           | —                 |
| Seen again, both changed **(B)**            | Yes     | `EXISTING_CHANGED`                                                | `hasMeaningfulChange`                                       | —                 |
| In approval, next crawl no change           | Yes     | **(A)** hidden dup or **(B)** `EXISTING_UNCHANGED`                | Branch on `resolveSourceListingByIdentity`                  | —                 |
| In approval, auction changed                | Yes     | **(A)** new DRAFT on case; **(B)** UPDATE                         | Observation + attach                                        | —                 |
| In approval, property changed               | Yes     | Same as auction-changed row                                       | Same                                                        | —                 |
| In approval, both changed                   | Yes     | Same                                                              | Same                                                        | —                 |
| Approved not published, no change           | Yes     | Same as **(B)** unchanged                                         | Linked path                                                 | —                 |
| Approved not published, auction changed     | Yes     | Same as **(B)** auction changed                                   | Linked UPDATE                                               | —                 |
| Approved not published, property changed    | Yes     | Same as **(B)** property changed                                  | Linked UPDATE                                               | —                 |
| Approved not published, both changed        | Yes     | Same as **(B)** both changed                                      | Linked UPDATE                                               | —                 |
| Published, no change                        | Yes     | Same as **(B)** unchanged (publish ignored on ingest)             | Linked path                                                 | —                 |
| Published, auction changed                  | Yes     | UPDATE case; public site updates after approve + publish pipeline | Linked UPDATE                                               | —                 |
| Published, property changed                 | Yes     | Linked UPDATE                                                     | Linked UPDATE                                               | —                 |
| Published, both changed                     | Yes     | Linked UPDATE                                                     | Linked UPDATE                                               | —                 |




### Different source (Source 2 vs Source 1, same Property A)


| Scenario                                                     | Handled | How                                                            | Code flow                                               | Proposed solution                                                                          |
| ------------------------------------------------------------ | ------- | -------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| S1 seen; S2 first fetch (any payload vs S1)                  | Yes     | S2 always `NEW_UNLINKED` + separate CREATE case                | S2 `handleFirstObservation`; subject `source:{S2}:sr:…` | —                                                                                          |
| S2 while S1 in approval                                      | Yes     | Second OPEN case; `possibleMatches` / `hasPossibleDuplicate`   | `findPossiblePropertyMatches` on case detail            | —                                                                                          |
| S2 while S1 approved DRAFT or published                      | Yes     | Same NEW_UNLINKED; hints to existing Property                  | Case detail                                             | —                                                                                          |
| **Auto-link S2 to S1 Property on ingest**                    | Yes     | Grouped by address fingerprint (one match → joined / enrichment case; several → separate case + `hasPossibleDuplicate`) | `reviewCases/intake/crossSourceMatch.service.ts` | Manual merge / separate still available |
| S2 repeat crawl before S2 approved                           | Yes     | Same as S1 **(A)** rules for S2 identity                       | `handleFirstObservation` + attach                       | —                                                                                          |
| S2 repeat crawl after S2 listing linked to shared Property   | Yes     | Same as S1 **(B)** on **S2’s** SourceListing                   | `handleLinkedObservation` for S2                        | —                                                                                          |
| In approval: S2 first crawl no change vs S1                  | Yes     | NEW_UNLINKED + separate case (not “no change vs S1” at ingest) | S2 first observation                                    | —                                                                                          |
| In approval: S2 auction / property / both changed vs S1      | Yes     | Still first S2 sight → CREATE case with S2 payload             | S2 `NEW_UNLINKED`                                       | —                                                                                          |
| Approved not published: S2 first crawl (all change variants) | Yes     | NEW_UNLINKED + matches to S1 Property in UI                    | Detail + approve link                                   | —                                                                                          |
| Published: S2 first crawl (all change variants)              | Yes     | Same; publish irrelevant to ingest                             | Same                                                    | —                                                                                          |


---



## 6. Operations HTTP, review queue, and approval

Base path: `/api/v1/operations`. Review routes: `src/routes/operations/reviewCases.ts`.

### Review queue

`GET /api/v1/operations/reviewCases` — operator queue (not `GET /operations/candidates` for primary inbox).

Every list view (open, My drafts, approval inbox, approved, rejected) reads Elasticsearch `operations_review` (`ELASTICSEARCH_REVIEW_CASES_INDEX`); there is no Postgres fallback for the list (`503 SEARCH_UNAVAILABLE` if search is down). Prev/next navigation reads the same index (`503` when it is down).

Optional query: `includeFacets`, `sort=auctionStartsAt`, `q`, `sourceId`, `caseType`, `hasPossibleDuplicate`, `inbox=approval`, etc.

Case screen: `GET /reviewCases/:id` — merged draft, conflicts, documents, `possibleMatches`.

### Search index

Sync after correct, draft, submit, decide, document hide, observation, merge. Terminal statuses stay in the index. Repair: `npm run index:review-cases`. Cold start: `npm run db:deploy` then full index rebuild.

### Enrichment and edits

- Field union on case — not an ES feature; `fieldSelections` on case.
- `PATCH /operations/candidates/:id` — contribution corrections.
- `PATCH /reviewCases/:id/draft` — case-level selections.
- Documents: scraper `/ingestion/assets/*`; admin candidate document upload routes; soft-hide via visibility PATCH.



### Decisions and approval chain


| Route                             | Schema                         | Services                                                               |
| --------------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| `POST /reviewCases/:id/submit`    | `reviewCaseSubmitBodySchema`   | `operationsReviewCaseSubmit.service.ts` → candidate `PENDING_APPROVAL` |
| `POST /reviewCases/:id/decisions` | `reviewCaseDecisionBodySchema` | `operationsReviewCaseDecision.service.ts`                              |
| `POST /reviewCases/:id/merge`     | `reviewCaseMergeBodySchema`    | `operationsReviewCaseMerge.service.ts`                                 |


**Decision flow:**

- Reject while primary `DRAFT`: `rejectReviewCaseTransaction` — case `REJECTED`.
- After submit: approve / reject / request-changes on approval steps — `reviewCaseApprovalActions.service.ts`.
- All steps approved → `approveReviewCaseTransaction` → `applyCatalogueDecision` → `applyCatalogueDecisionByAction` in `candidateApprovalActions.service.ts` (creates/updates **Property + SourceListing + Auction together**).

**Catalogue actions:** `CREATE_NEW` | `LINK_EXISTING` | `CONFIRM_NO_CHANGE` chosen in `reviewCaseDecisionActions.service.ts` from `catalogueActionIntent`, linked ids, and optional `propertyId` on approve body.

Permissions: `candidate:review`, `candidate:approve`; `GET /auth/me` for permissions and `groups[]` for `groupId` on decisions.

---



## 7. Enum reference

Source: `prisma/schema.prisma`. Template: **stored on** → **meaning** → **set by** → **key files**.

### Ingestion pipeline



#### `CrawlRunMode`

- **Values:** `INVENTORY`, `TARGETED`, `DEVELOPMENT`
- **Stored on:** `CrawlRun.mode`
- **Set by:** run start request — `contracts/v1/runStart.ts`, `crawlRun.service.ts`



#### `CrawlRunStatus`

- **Values:** `STARTED`, `RECEIVING`, `COMPLETED`, `FAILED`
- **Stored on:** `CrawlRun.status`
- **Set by:** start → `STARTED`; batch accept → `RECEIVING`; complete/fail endpoints — `crawlRunLifecycle.ts`, `batchAcceptance.service.ts`



#### `IdempotencyState`

- **Values:** `IN_PROGRESS`, `COMPLETED`
- **Stored on:** idempotency records
- **Set by:** `idempotencyRecord.service.ts` on batch/run/asset endpoints



#### `IngestionAssetKind`

- **Values:** `DOCUMENT`, `PHOTO`, `SOURCE_SNAPSHOT`
- **Stored on:** asset upload rows
- **Set by:** mint/complete — `ingestionAssetUpload.service.ts`



#### `IngestionAssetUploadStatus`

- **Values:** `PENDING`, `COMPLETED`
- **Stored on:** `IngestionAssetUpload.status`



#### `IngestionAssetSourceOrigin`

- **Values:** `SCRAPED`, `ADMIN`
- **Stored on:** asset uploads (admin vs scraper origin)



#### `CandidateStatus`

- **Values:** `VALID`, `INVALID`, `DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `REJECTED`, `DUPLICATE`
- **Stored on:** `IngestionCandidate.status`
- **Set by:**
  - Batch: `VALID`/`INVALID` — `batchCandidate.ts`
  - Observation: `DRAFT`, `APPROVED`, `DUPLICATE` — `sourceListingObservation.service.ts`
  - Submit: `PENDING_APPROVAL` — submit service
  - Final approve: `APPROVED` — `reviewCaseDecisionActions.service.ts`
  - Reject paths: `REJECTED` where applicable



#### `AssetClass`

- **Values:** `PROPERTY`, `VEHICLE`, `MACHINERY`
- **Stored on:** `IngestionCandidate.assetClass`, `Property.assetClass`



### Observation and review



#### `ObservationResolution`

- **Values:** `NEW_UNLINKED`, `NEW_BOOTSTRAPPED`, `EXISTING_UNCHANGED`, `EXISTING_CHANGED`, `REACTIVATED`
- **Stored on:** `IngestionCandidate.observationResolution`
- **Set by:** `sourceListingObservation.service.ts` on observe
- `NEW_BOOTSTRAPPED`**:** not written on ingest; derived for display in `operationsCandidateResolution.ts`



#### `ReviewCaseType`

- **Values:** `CREATE`, `UPDATE`, `REACTIVATION`, `CROSS_SOURCE_ENRICHMENT`
- **Stored on:** `ReviewCase.caseType`
- **Set by:** `caseTypeFromResolution` on attach; merge sets `CROSS_SOURCE_ENRICHMENT`



#### `ReviewCaseStatus`

- **Values:** `OPEN`, `APPROVED`, `REJECTED`, `SUPERSEDED`
- **Stored on:** `ReviewCase.status`
- **Set by:** open on create; close on approve/reject; `SUPERSEDED` on merge source case



#### `CandidateQueueDisposition`

- **Values:** `QUEUE`, `HIDDEN_DUPLICATE`, `RESOLVED`
- **Stored on:** `IngestionCandidate.queueDisposition`
- **Set by:** `attachCandidateToReviewCase` — queue work, hide exact dup, or auto-ack unchanged



#### `CatalogueActionIntent`

- **Values:** `CREATE`, `UPDATE`, `NO_CHANGE`
- **Stored on:** `ReviewCase.catalogueActionIntent`
- **Set by:** `catalogueIntentFromResolution` on attach; drives `applyCatalogueDecision`



#### `ApprovalStepStatus`

- **Values:** `BLOCKED`, `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`
- **Stored on:** `ReviewCaseApprovalStep.status`
- **Set by:** submit creates cycle; decisions advance steps — `reviewCaseApprovalActions.service.ts`



### Catalogue



#### `PropertyStatus`

- **Values:** `DRAFT`, `ACTIVE`, `ARCHIVED`
- **Stored on:** `Property.status`
- **Set by:** materialization → `DRAFT`; publication → `ACTIVE` — `propertyLifecycle.service.ts`



#### `PropertyAreaUnit`

- **Values:** `SQ_FT`, `SQ_M`, `SQ_YARD`, `ACRE`, `HECTARE`, and the regional units `CENT`, `DECIMAL`, `GUNTHA`, `KANAL`, `MARLA`, `BIGHA` (kept as the source writes them; duplicate matching does not compare their size, since several vary by state)
- **Stored on:** property area fields



#### `SourceListingStatus`

- **Values:** `ACTIVE`, `STALE_CANDIDATE`, `ARCHIVED`
- **Stored on:** `SourceListing.status`
- **Set by:** stale evaluation, archive, reactivation on approve — catalogue/stale modules



#### `AuctionStatus`

- **Values:** `DRAFT`, `SCHEDULED`, `OPEN`, `CLOSED`, `CANCELLED`
- **Stored on:** `Auction.status`
- **Set by:** record on materialization — `catalogueMaterialization.ts`



#### `DocumentReviewStatus`

- **Values:** `PENDING`, `APPROVED`, `REJECTED`
- **Stored on:** `PropertyDocument.reviewStatus`
- **Set by:** document review / approval flows



### Newsletter



#### `NewsletterSubscriptionStatus`

- **Values:** `ACTIVE`, `PAUSED`, `UNSUBSCRIBED`
- **Stored on:** `NewsletterSubscription.status`



#### `NewsletterCriterionStatus`

- **Values:** `ENABLED`, `DISABLED`
- **Stored on:** criterion rows



#### `NewsletterRunStatus`

- **Values:** `PROCESSING`, `COMPLETED`, `FAILED`
- **Stored on:** newsletter run batches



#### `NewsletterEmailJobStatus`

- **Values:** `QUEUED`, `PROCESSING`, `SENT`, `SKIPPED`, `FAILED`
- **Stored on:** email job rows



### Platform (auth and audit)



#### `IdentityStatus` — `User` / identity: `ACTIVE`, `DISABLED`



#### `UserType` — `CUSTOMER`, `ADMIN`



#### `SourceStatus` — `ACTIVE`, `DISABLED`



#### `ScraperStatus` — `ACTIVE`, `DISABLED`



#### `CredentialStatus` — `ACTIVE`, `REVOKED`, `EXPIRED`



#### `PrincipalType` — `HUMAN`, `SCRAPER`, `PUBLIC` (audit / auth context)



#### `SessionStatus` — `ACTIVE`, `REVOKED`, `EXPIRED`



#### `AuditActorType` — `HUMAN`, `SCRAPER`, `SYSTEM` on `AuditEvent`

---



## 8. Enum relationships

```mermaid
flowchart LR
  subgraph observe [After observation]
    OR[ObservationResolution]
    OR --> CS[CandidateStatus]
    OR --> QD[CandidateQueueDisposition]
    OR --> RCT[ReviewCaseType]
    OR --> CAI[CatalogueActionIntent]
  end

  subgraph case [Review case]
    RCS[ReviewCaseStatus OPEN]
    RCS --> RCS2[APPROVED REJECTED SUPERSEDED]
  end

  subgraph approve [Approval]
    ASS[ApprovalStepStatus]
    ASS --> mat[Property SourceListing Auction]
  end

  QD --> RCS
  CAI --> mat
  CS --> PENDING[PENDING_APPROVAL on submit]
  PENDING --> ASS
```



**Candidate status lifecycle (simplified):** `VALID` → observe → `DRAFT` | `APPROVED` | `DUPLICATE` → submit → `PENDING_APPROVAL` → case closed → `APPROVED` | `REJECTED`.

---



## 9. Code map (quick lookup)



### Ingestion


| Step  | Route                              | Parser                  | Orchestrator                                                                          | Observation                                                                                                    |
| ----- | ---------------------------------- | ----------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Batch | `POST /ingestion/runs/:id/batches` | `contracts/v1/batch.ts` | `batch.service.ts` → `batchAcceptValidated.service.ts` → `batchAcceptance.service.ts` | `observationCoordinator.service.ts` → `sourceListingObservation.service.ts` → `reviewCaseIngestion.service.ts` |




### Operations


| Step       | Route                             | Schema                         | Service chain                                                                                                                                                       |
| ---------- | --------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List queue | `GET /operations/reviewCases`     | `schemas/reviewCase.ts` query  | `operationsReviewCaseQuery.service.ts` + ES                                                                                                                         |
| Detail     | `GET /operations/reviewCases/:id` | —                              | `operationsReviewCaseDetail.service.ts`                                                                                                                             |
| Submit     | `POST …/submit`                   | `reviewCaseSubmitBodySchema`   | `operationsReviewCaseSubmit.service.ts`                                                                                                                             |
| Decide     | `POST …/decisions`                | `reviewCaseDecisionBodySchema` | `operationsReviewCaseDecision.service.ts` → `reviewCaseApprovalActions.service.ts` / `reviewCaseDecisionActions.service.ts` → `candidateApprovalActions.service.ts` |
| Merge      | `POST …/merge`                    | `reviewCaseMergeBodySchema`    | `operationsReviewCaseMerge.service.ts`                                                                                                                              |




### Where to change request bodies

- **Routes** wire parsing only — `src/routes/ingestion/`*, `src/routes/operations/*`.
- **Ingestion bodies:** `src/modules/ingestion/contracts/v1/`* + `schemas/ingestionAsset.ts`.
- **Operations bodies:** `src/schemas/reviewCase.ts`, `candidateCorrection.ts`, etc.
- **Business logic:** `src/modules/ingestion/`*, `src/modules/operations/*`, `src/modules/catalogue/*`.



### Key files by responsibility


| File                                   | Responsibility                                |
| -------------------------------------- | --------------------------------------------- |
| `sourceListingIdentity.service.ts`     | Per-source listing lookup                     |
| `sourceListingObservation.service.ts`  | Resolution + candidate status on observe      |
| `reviewCaseIngestion.service.ts`       | Case attach, dup hide, intent/type            |
| `reviewSubjectResolution.service.ts`   | Subject keys                                  |
| `propertyFingerprint.service.ts`       | Possible duplicate matches                    |
| `reviewCaseDecisionActions.service.ts` | Case approve/reject TX, catalogue action pick |
| `candidateApprovalActions.service.ts`  | Property + listing + auction materialization  |
| `catalogueMaterialization.ts`          | Record → Prisma create/update shapes          |


---



## 10. Catalogue and publish

`GET /api/v1/operations/properties` and `/auctions` — `catalogue:read`. Rows visible when latest cycle’s lowest approval level is `APPROVED` (steward-approved). Early materialization can create `DRAFT` property before all levels finish.

`reference` = `PRP-` / `AUC-` + last 6 of `publicId`.

Publish: `POST /operations/properties/:id/publication` — `property:publish` → `ACTIVE`. See `[PUBLICATION.md](./PUBLICATION.md)`.

---



## 11. Public search

`GET /api/v1/public/properties` — only `ACTIVE` properties with a current auction, searched in Postgres (no Elasticsearch, nothing to repair). See [PUBLIC_DISCOVERY.md](./PUBLIC_DISCOVERY.md).

---



## 12. Newsletter

Only public properties (`ACTIVE`, `publishedAt`, not unpublished). Does not read review queue. Flow: subscription → scheduler → `newsletterProcessingWorker` → `newsletterEmailWorker`. Details: `[Newsletter.md](./Newsletter.md)`.

---



## 13. What the admin UI should call

Do not add `/facets`, `/counts`, or `/reject`. Use `GET /operations/reviewCases` and `POST /reviewCases/:id/decisions`.

- Session: `GET /auth/me` — permissions and `groups[]` for `groupId`.
- Queue: list endpoint with display fields; detail only on case screen.
- Tab badges: same list with `limit=1`, read `total`.
- Reject from To review: `decision: REJECT` with `candidate:review`; after submit needs `candidate:approve`.
- Catalogue: use payload `reference` and `publicId`.
- Stale open queue: run `npm run index:review-cases`.

---



## 14. Related docs

- [`SCENARIO_FLOW_BY_SITUATION.md`](./SCENARIO_FLOW_BY_SITUATION.md) — flow at each crawl/review situation (steps + code pointers)
- [`SCRAPER_TO_PUBLIC_FLOW.md`](./SCRAPER_TO_PUBLIC_FLOW.md) — v1 record fields, BaankNet demo path; scenario matrices and enums are in **§5–§8** of this doc
- `[PUBLICATION.md](./PUBLICATION.md)` — publish, unpublish, archive
- `[PUBLIC_DISCOVERY.md](./PUBLIC_DISCOVERY.md)` — public search parameters
- `[ADMIN_CATALOGUE_API.md](./ADMIN_CATALOGUE_API.md)` — steward catalogue visibility
- `[Newsletter.md](./Newsletter.md)` — subscription and email behavior

