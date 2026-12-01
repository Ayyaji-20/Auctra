# Auctra API — Architecture Guide

The single reference for how the API is put together. Other files in `docs/` describe
individual features in more depth; **where they disagree with this guide, this guide and
the code win.** Last revised after the 2026-10 backend rewrite.

---

## 1. What the API does

Auctra collects bank-auction property listings from portals, has people review and approve
them, and publishes approved properties to a public website.

```
Scraper (Python, auctra-scrapers)            Admin UI (auctra-admin-ui)          Public site / customers
  │ API key + Idempotency-Key                  │ session tokens at_… / rt_…          │ anonymous / customer login
  ▼                                            ▼                                     ▼
/ingestion ─► IngestionCandidate ─► SourceListing ─► ReviewCase ─► approval steps ─► Property / Auction
 runs,         (VALID/INVALID)      observation      (one per       (approver groups   (DRAFT) ─► publish ─► ACTIVE
 batches,                           NEW/CHANGED/      subject)        by level)                         │
 assets                             UNCHANGED/                                                          ▼
                                    REACTIVATED                                          /public/properties (search)
                                                                                         newsletter emails (SQS → SES)
```

Stack: Fastify · Prisma/PostgreSQL (source of truth) · Elasticsearch (search copies) ·
S3 (documents, photos) · SQS + SES (newsletter) · Zod (validation).

---

## 2. Folder map (`src/`)

| Folder | What lives there |
|---|---|
| `server.ts`, `app.ts` | Process entry and app assembly: infra plugin, super-admin bootstrap (dev/test), route registration |
| `routes/` | HTTP layer only: parse input, call a guard, call a service, send the envelope |
| `modules/` | Business logic, one folder per area (below) |
| `dao/` | Prisma queries only — no business rules, no transactions of their own, no HTTP errors |
| `http/` | HTTP plumbing: `guards.ts` (auth preHandlers), `actor.ts` (`requestActor`), `validate.ts` (Zod parse helpers), `envelope.ts`, `errors.ts`, `errorHandler.ts`, `pagination.ts`, `requestId.ts` |
| `infra/` | Connections and drivers, built once by `createInfra()`: `db.ts` (Prisma primary + replica), `search.ts` (Elasticsearch helpers, `TOTAL_HITS_CAP`), `s3.ts`, `queue.ts` + `queueConsumer.ts` (SQS, memory driver for tests), `email.ts` (SES, memory driver), `logger.ts`, `plugin.ts` (Fastify plugin; creates all search indexes at boot) |
| `shared/` | Pure helpers with no I/O: `canonicalHash.ts`, `dates.ts`, `objects.ts` |
| `lib/` | Small domain helpers: tokens, principal, rate limits, fingerprints, review references |
| `schemas/` | Zod schemas for request bodies/queries and stored-JSON shapes |
| `interfaces/` | TypeScript types for service inputs/outputs |
| `config/` | `env.ts` (the only place `process.env` is read and validated), auth/email/newsletter config |
| `workers/` | Separate long-running processes: the two newsletter SQS consumers and the log shipper (`runtime.ts` gives them start/stop/shutdown) |
| `templates/email/` | Email templates |

Repository root: `scripts/` (all one-off and maintenance commands — §10), `contracts/ingestion/v1/`
(the published scraper contract), `prisma/` (schema, migrations, seed), `test/` (Vitest).

### `modules/`

| Module | Responsibility |
|---|---|
| `ingestion/` | Scraper API: crawl runs (start/close), batches, asset uploads, idempotency records, queries. `contracts/v1/` holds the Zod contract the scraper JSON schemas are generated from |
| `catalogue/` | **Write side** of the catalogue: listing observation (new/changed/unchanged), the catalogue field registry (`catalogueFields.ts`), field diffs, stale-listing evaluation |
| `operations/` | Admin workflows, split by area — see below |
| `discovery/` | Public property list (Postgres search: `publicPropertySearchQuery.ts`, `publicPropertyList.service.ts`, `dao/publicPropertySearch.dao.ts`) and detail |
| `newsletter/` | Subscriptions, matching, email building, the scheduler tick and the two SQS job handlers |
| `auth/`, `access/`, `users/` | Login/sessions/tokens, groups/permissions/super admin, user admin |
| `sources/`, `scrapers/`, `audit/`, `email/` | Source + scraper registry, audit trail, transactional emails |
| `maintenance/` | Expired sessions/tokens/rate-limit buckets/idempotency rows (run by `npm run cleanup:expired`) |

### `modules/operations/`

| Folder | Covers |
|---|---|
| `candidates/` | Candidate inbox, detail, correction, admin document upload, document hide/restore, effective-record merging |
| `reviewCases/` (root) | Case list/detail/navigation, the field "union" across contributions, steward edits: draft, merge, separate, legacy submit |
| `reviewCases/intake/` | Ingestion → review case: open/reuse a case, same-portal revisions, cross-source matching, duplicate detection |
| `reviewCases/approval/` | Paired property + auction approval: submit, per-step decisions, sign-offs and retained approvals, final outcome (`caseOutcome`), writing catalogue rows (`catalogueWrite`), document decisions |
| `reviewCases/search/` | `operations_review` index: mapping, document, query, sync, full reindex |
| `catalogue/` | **Read side** for the Admin UI catalogue: property/auction workflow lists and summaries (`operations_catalogue_workflow` index) and details (Postgres) |
| `properties/` | Publish / unpublish / archive / send back a waiting update, publish guards and the approval evidence check, direct edit of unpublished properties, property document review |
| root files | Approver groups, reference data, workflow metrics, source listing list/archive |

Note the two "catalogue" folders: `modules/catalogue` **writes** catalogue rows from approved
records; `modules/operations/catalogue` **reads** them for the Admin UI.

---

## 3. A request, top to bottom

1. **Route** (`routes/…`) — a `preHandler` guard from `http/guards.ts` authenticates and checks
   permission, setting `request.principal`. Services get a `RequestActor` from `requestActor(request)`
   (`http/actor.ts`); routes never read `request.principal` directly.
2. **Validate** — `parseRequestBodyOrThrow` / `parseQueryOrThrow` / `parseParamsOrThrow`
   (`http/validate.ts`) with a schema from `schemas/`. Invalid input → `400`.
3. **Service** (`modules/…`) — business rules; opens `prisma.$transaction` when several writes must
   succeed together; writes an audit event in the same transaction (`modules/audit/audit.service.ts`).
4. **DAO** (`dao/…`) — the Prisma calls.
5. **After commit** — best-effort search-index sync (failures are logged, never fail the request).
6. **Response** — `sendSuccess` (`http/envelope.ts`); errors via `http/errorHandler.ts`:

```jsonc
{ "success": true,  "data": { … }, "meta": { "requestId": "…", "nextCursor": "…", "limit": 20 } }
{ "success": false, "error": { "code": "VERSION_CONFLICT", "message": "…", "retryable": false, "details": [] },
  "meta": { "requestId": "…" } }
```

Lists return `data.items` (+ `total`/`facets` where available) with paging in `meta`. Search-backed
totals stop counting at 10,000 and then return `totalCapped: true` (show "10,000+"). The Admin UI and
the scrapers depend on this envelope — do not change its shape.

Errors are `AppError` subclasses in `http/errors.ts` (`NotFoundError` 404, `ConflictError` 409,
`SearchUnavailableError` 503, …). Every mutable row has a `version`; stale writes get
`409 VERSION_CONFLICT`. Concurrent-insert races are retried once or answered with `409`, never `500`.

---

## 4. The pipeline

### 4.1 Ingestion (scraper → candidates)
`routes/ingestion` → `modules/ingestion`. Every write needs an `Idempotency-Key`; replays return the
stored response with `200` (first success is `201`). Request records (`idempotency_records`) are
claimed `IN_PROGRESS`, completed with the response, and taken over when their lock expires; reusing
a key with a different body → `409 IDEMPOTENCY_KEY_REUSED`. Shared logic:
`idempotencyRecord.service.ts`.

| Step | File |
|---|---|
| `POST /runs` start a crawl run | `crawlRunStart.service.ts` |
| `POST /assets/uploadUrl → PUT to S3 → /assets/complete` | `ingestionAssetUpload.service.ts` (storage key: `ingestionAssetKey.service.ts`; files stored under the old dot-less key are still found) |
| `POST /runs/:id/batches` (sequence must be last+1) | `batch.service.ts` (each record is parsed once) |
| each valid record → listing observation → review case | `observationCoordinator.service.ts` → `catalogue/sourceListingObservation.service.ts` → `operations/reviewCases/intake/reviewCaseIntake.service.ts` |
| `POST /runs/:id/complete` or `/fail` | `crawlRunClose.service.ts` (complete may advance the scraper schedule and mark unseen listings `STALE_CANDIDATE`) |

Observations run **after** the batch transaction commits, one transaction per candidate; a replayed
batch finishes any that were not done. If two observations race to create the same listing or case,
the losing one is retried once in a fresh transaction.

### 4.2 Intake (candidate → review case)
`reviewCaseIntake.service.ts` routes each observation (the full rules are in the comment at the top of that file):
1. **Unchanged** listing → may retire a stale queued change; candidate `RESOLVED`.
2. **No catalogue link yet** → same portal already has an open case → *same-portal revision*
   (`portalRevision.ts`); otherwise one matching property elsewhere (same address fingerprint,
   and the comparison is not blocked) with an open case → join it (*cross-source*); otherwise
   open a case for this portal listing. Full rules: [docs/DUPLICATE_MATCHING.md](./DUPLICATE_MATCHING.md).
3. **Linked to a property** (update / reactivation) → open or reuse that property's case.

New data arriving while approval is running **resets the approval cycle** (approvers must look again).
The "possible duplicate" flag is computed on read and stored only by the search sync, when it changes.

### 4.3 Review and approval
- **Steward (data entry)** reviews the case, edits the draft/field selections, merges or separates
  cases (separate keeps the most recently observed candidate on the case), then **submits**.
- **Paired workflow** (cases with an auction, `approval/reviewCasePairSubmit.service.ts`): submit
  snapshots a *property subject* and an *auction subject* and creates one approval step per approver
  group (`approver_groups`, ordered by `level`); the lowest level is `PENDING`, the rest `BLOCKED`.
  Approvers work in the approval workspace: approve the pair, return one subject to the steward
  (request changes) or reject (closes the case). A subject whose content is identical to one
  already approved for the same property keeps that approval (*retained*).
- **Legacy workflow** (`POST /reviewCases/:id/submit` and `/decisions`): still used for cases with no
  auction, for the steward's whole-review reject after a send-back, and for rounds started before the
  paired workflow. To be removed together with the Admin UI changes.
- **Only the final approval writes the catalogue** (`approval/caseOutcome.service.ts` →
  `approval/catalogueWrite.service.ts`): Property (`DRAFT`), SourceListing, Auction.
  If two approvals race to create the same listing, the loser gets `409 SOURCE_LISTING_ALREADY_EXISTS`.

#### Where approval data lives

| Data | Stored in | Written by |
|---|---|---|
| Property/auction subjects per cycle (snapshot, content hash, revision, status) | `review_cases.approval_state` JSON (compare-and-swap updates) | `dao/reviewCaseSubject.dao.ts` |
| Which pair each approval step signed off, at which step version (direct or carried forward) | `approval_signoffs` table | `approval/pairApprovalWrites.ts`, `approval/submissionSubjectWrites.ts` |
| Approvals reused from an earlier case, with the original reviewers | `retained_approvals` table | `approval/submissionSubjectWrites.ts` |
| What the final approval wrote (property, listing, auction, approved pair, catalogue hash) | `review_cases.approval_record` | `approval/caseOutcome.service.ts` |
| Cycle submitted through the paired workflow | `review_cases.paired_cycle` | `approval/reviewCasePairSubmit.service.ts` |
| History: who did what, sent-back notes, feedback cards, activity | `audit_events` | every write |

All of these are written in the same transaction as the decision. Approval and publish checks read
only the tables/columns above; `audit_events` is history (feedback cards, activity, comparisons).
Existing data is copied from the audit log once by `npm run backfill:signoffs` (§10).

### 4.4 Publishing
`operations/properties/propertyLifecycle.service.ts`: `DRAFT → ACTIVE` (publish), `ACTIVE → DRAFT`
(unpublish), `→ ARCHIVED`. An approved update of a live property waits (`awaitingPublishAt`) until a
publisher publishes it or sends it back (`propertyUpdatePublish.service.ts`; both check the
property version). Publishing requires current sign-offs from every approver group for both subjects
(`pairPublicationEvidence.ts`), live catalogue content matching the approval record
(`pairCatalogueBinding.ts`), and `propertyPublishGuards.ts`. The public list reads `properties.status`
directly, so publish, unpublish and archive are visible immediately with no index to update.

### 4.5 Public discovery
`GET /public/properties` is one Postgres query on the read replica: filters, text search
(`properties.search_text`, `pg_trgm` typo matching) and keyset paging over the current auction copied
onto each property by a trigger (`current_auction_*`). See `docs/PUBLIC_DISCOVERY.md`. Supports dynamic sorting (`sort`: `date_asc`, `date_desc`, `price_asc`, `price_desc`, and aliases `soonest`, `latest`, `price_low_to_high`, `price_high_to_low`) with cursor pagination tie-broken by `publicId` in the same direction as the sort. Rate-limited per IP.
A query over `PUBLIC_DISCOVERY_SEARCH_TIMEOUT_MS` → `503 SEARCH_UNAVAILABLE`.

### 4.6 Newsletter
```
OS cron ─POST /public/newsletter/trigger (x-cron-secret)─► scheduler tick (newsletterScheduler.service.ts)
   ─► SQS processing queue ─► workers/newsletterProcessing.worker.ts (match properties, store the selection on an email job)
   ─► SQS email queue      ─► workers/newsletterEmail.worker.ts (send the stored selection via SES,
                                                                  mark SENT, record deliveries, schedule next run)
```
Job logic: `modules/newsletter/newsletterJobs.service.ts`. The email job is marked `SENT` right after
the provider accepts it, so a retry of the bookkeeping never sends twice. Failed messages are retried
with backoff (30 s doubling to 15 min, `infra/queueConsumer.ts`); after 5 attempts the schedule moves
on. Matching reads the read replica (`DATABASE_REPLICA_URL`, falls back to the primary). Subscribing
again after unsubscribing reactivates the same subscription. The trigger needs
`NEWSLETTER_TRIGGER_SECRET` (required in production).

### 4.7 Status values

| Entity | Values |
|---|---|
| Crawl run | `STARTED → RECEIVING → COMPLETED / FAILED` |
| Candidate | `VALID / INVALID → DRAFT → PENDING_APPROVAL → APPROVED / REJECTED`; also `DUPLICATE` |
| Candidate queue disposition | `QUEUE` (open work), `HIDDEN_DUPLICATE`, `RESOLVED` |
| Review case | `OPEN → APPROVED / REJECTED / SUPERSEDED`; type `CREATE / UPDATE / REACTIVATION / CROSS_SOURCE_ENRICHMENT` |
| Review subject | `PENDING → APPROVED / CHANGES_REQUESTED / REJECTED` |
| Approval step | `BLOCKED → PENDING → APPROVED / REJECTED`; `CANCELLED` when a cycle is reset |
| Property | `DRAFT` (approved, not public) → `ACTIVE` (published) → `ARCHIVED` |
| Source listing | `ACTIVE → STALE_CANDIDATE → ARCHIVED` |
| Auction | `DRAFT / SCHEDULED / OPEN / CLOSED / CANCELLED` |
| Newsletter email job | `QUEUED → PROCESSING → SENT / SKIPPED / FAILED` |

---

## 5. Search indexes

Postgres is the source of truth; each index is a copy, written after commit (best effort) and
rebuildable from Postgres. All indexes are created at API startup (`infra/plugin.ts`).

| Index (env var) | Read by | Written by | Rebuild |
|---|---|---|---|
| `operations_review` (`ELASTICSEARCH_REVIEW_CASES_INDEX`) | Admin review queue and prev/next navigation (search-only; `503` when search is down) | `reviewCases/search/reviewCaseSearchSync.ts` | `npm run index:review-cases` |
| `operations_catalogue_workflow` (`ELASTICSEARCH_CATALOGUE_WORKFLOW_INDEX`) | Admin catalogue property/auction lists, tabs and summaries | `operations/catalogue/catalogueWorkflowIndex.ts` | `npm run index:workflow` |
| `auctra-logs` (`ELASTICSEARCH_LOGS_INDEX`) | log search | `workers/logShipper.worker.ts` | — (old entries: `npm run logs:cleanup`) |

Full rebuilds page through Postgres and Elasticsearch, so they work at any size. `npm run es:reset`
drops and rebuilds all of them. After changing data directly in the database (seed, Prisma Studio),
run the matching rebuild.

---

## 6. Auth and permissions

| Caller | Credential | Guard (`http/guards.ts`) |
|---|---|---|
| Human (admin/customer) | `Authorization: Bearer at_…` access token; `rt_…` refresh token | `requireHumanAuth`, `requirePermission`, `requireAnyPermission` |
| Scraper | `Authorization: Bearer <keyId>.<secret>` (issued once at scraper registration) | `requireScraper(permission)`, `requireScraperConfigRead` |
| Scraper **or** human | either of the above | `requireIngestionRead` (ingestion query endpoints) |
| OS cron | `x-cron-secret` header | `requireCronSecret` |

`request.principal` is a `HumanPrincipal | ScraperPrincipal` union (`lib/principal.ts`); resolved
principals are cached for a few seconds (`modules/auth/principalCache.ts`) and the cache is cleared on
any access change. Permissions (`modules/access/permissions.ts`): `source:manage`,
`scraper:manage`, `ingestion:write`, `ingestion:read`, `candidate:review`, `candidate:approve`,
`property:publish`, `catalogue:read`, `lead:read`, `lead:update`, `access:manage`.
Users get permissions through groups; members of the **Super Admin** group bypass all checks.
Only a Super Admin can add or remove Super Admin members, including when creating a user.
`CUSTOMER` users can never join a group. Approving additionally requires membership of the
approver group whose step is pending. User, group, permission and membership changes are audited.

Super admin: in dev/test it is bootstrapped on every start with a fixed password
(`modules/access/superAdmin.ts`, never in production); in production create one with
`npm run admin:provision`. Permission rows: `npm run sync:permission`.

---

## 7. Conventions

- **Layers**: routes stay thin; services hold rules and transactions; DAOs hold queries.
  One-off setup code (`access/superAdmin.ts`, permission sync) may call Prisma directly.
- **Prisma only**: no raw SQL in application code or scripts.
- **Config**: read env only through `config/env.ts`. Production refuses to start without
  `JWT_SECRET`, `FRONTEND_URL`, `API_PUBLIC_URL`, `NEWSLETTER_TRIGGER_SECRET`.
- **Audit**: every human/scraper write records an audit event in the same transaction; action names
  are the typed `AuditAction` union (`interfaces/audit.interface.ts`).
- **Concurrency**: versioned updates (`where: { id, version }`) or a row lock before reading what a
  decision depends on; never a check outside the transaction followed by an unguarded write.
- **Deletes**: soft delete only (status/flags); cleanup is a manual script, never a background job.
- **Pagination**: cursor-based (`http/pagination.ts`), default 20, max 100.
- **Comments**: sparse; explain *why*, not *what*.

---

## 8. Scraper contract

The ingestion contract is defined in Zod (`modules/ingestion/contracts/v1`) and published as JSON
Schemas + fixtures in `contracts/ingestion/v1/`. The scraper repo pins `manifest.json`'s checksum.
The `/ingestion/*` endpoints and this contract are frozen; only additive fields are allowed.

- `npm run contracts:hand-off` regenerates schemas, recomputes the checksum and prints the pin values.
- A unit test fails if the committed schemas or `error-codes.json` drift from the Zod source.
- `npm run contracts:joint` checks the scraper repo's pin and runs the joint contract suite.
- The checksum covers fixtures only; a schema change needs a coordinated scraper release.

---

## 9. Running and testing

```bash
npm run docker:up:infra   # Postgres + Elasticsearch
npm run db:deploy         # migrations
npm run dev               # API with watch
npm test                  # full suite
npm run verify            # build + typecheck + lint + tests
```

Each `vitest run` creates its own database (`auctra_test_run_<time>_<pid>`, see
`test/globalSetup.ts`) and drops it afterwards. Elasticsearch is replaced by an in-memory mock in
tests (`test/helpers/mockElasticsearchClient.ts`), SQS and SES by memory drivers; S3 calls are stubbed
where needed. Check real-Elasticsearch behaviour with a script against the local cluster.

Workers: `npm run worker:newsletter-processing`, `npm run worker:newsletter-email`,
`npm run worker:log-shipper` (or the `docker:newsletter:*` commands).

---

## 10. One-off and maintenance commands

| Command | When |
|---|---|
| `npm run backfill:signoffs` (`-- --dry-run`) | Once, after the 2026-10-29 migrations and before the new API takes traffic: copies sign-offs, retained approvals, approval records and paired cycles out of the audit log. Safe to re-run |
| `npm run repair:hidden-documents` (`-- --dry-run`) | Once, after deploying the 2026-10-29 document fix: un-hides files that an earlier hide on another listing had hidden |
| `npm run fingerprints:recompute` | After changing the address-fingerprint rule |
| `npm run index:*`, `npm run es:reset` | Rebuild search copies (§5); `es:reset` also deletes the retired `operations_catalogue` index |
| `npm run cleanup:expired` | Remove expired sessions, tokens, rate-limit buckets, idempotency rows |
| `npm run logs:cleanup` | Remove old entries from `auctra-logs` |
| `npm run legacy:resubmit` | Move legacy approval rounds onto the paired workflow |
| `npm run admin:provision`, `npm run sync:permission` | Production super admin; permission rows |

---

## 11. Known issues and open decisions

| Topic | Status |
|---|---|
| Legacy `/reviewCases/:id/submit` and `/decisions` | Kept: still serve no-auction cases, the steward's whole-review reject and old rounds. Remove with the Admin UI changes |
| Newsletter: zero matches still send; manual triggers are not de-duplicated per period | Known — product decision pending |
| Newsletter: a worker crash between the provider accepting an email and marking it `SENT` can resend it after the stale-job timeout | Needs provider-side idempotency |
| "Current review case" chosen by `createdAt` in the publish gate but by `approvalCycle` in the catalogue | Open — pick one rule |
| Operations candidates/source-listings `total` is counted with the page cursor applied (shrinks on later pages) | Known |
| Run start fails fast on a concurrent identical request, while batch/close wait for it | Kept as is |

---

## 12. Debugging map

| Symptom | Start here |
|---|---|
| Scraper batch rejected | `ingestion/batch.service.ts`, then `contracts/v1/batch.ts` validation |
| Record not in review queue | `ingestion/observationCoordinator.service.ts` → `reviewCases/intake/reviewCaseIntake.service.ts`; then `npm run index:review-cases` |
| Approval stuck | `reviewCases/approval/approvalSteps.service.ts`, `approver_groups` table |
| Approvals not carried over / "not publishable" | `approval_signoffs`, `retained_approvals`, `review_cases.approval_record` for the case; `properties/pairPublicationEvidence.ts`, `pairCatalogueBinding.ts` |
| Approved but no property | `reviewCases/approval/caseOutcome.service.ts` → `catalogueWrite.service.ts` |
| Catalogue tab counts wrong | `operations/catalogue/catalogueWorkflow.service.ts`; `npm run index:workflow` |
| Published property not on the website | `properties/propertyLifecycle.service.ts`; check `properties.current_auction_id` (set by the auctions trigger) and `discovery/publicPropertySearchQuery.ts` |
| Wrong permissions | `http/guards.ts`, `modules/auth/principalCache.ts` |
| Newsletter not sent | `/public/newsletter/trigger` (secret), the two workers' logs, `newsletter_runs` / `newsletter_email_jobs` |
