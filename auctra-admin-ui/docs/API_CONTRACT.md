# Auctra Admin API contract

Integration boundary for the admin UI. Auth and list resources call the
Auctra API through a Next.js BFF. Pages do not render fixture catalogue data.

Base path: `/api/v1`  
Auth for humans: `Authorization: Bearer at_…`  
Envelope and pagination follow the API standards wiki.

## Envelope

Success:

```json
{
  "success": true,
  "data": {},
  "meta": { "requestId": "…", "nextCursor": null }
}
```

Error:

```json
{
  "success": false,
  "error": {
    "code": "STABLE_MACHINE_CODE",
    "message": "Safe human-readable message",
    "retryable": false,
    "details": []
  },
  "meta": { "requestId": "…" }
}
```

Lists use cursor pagination (`cursor`, `limit`, `meta.nextCursor`). Timestamps
are ISO-8601 UTC. Money is a decimal string plus currency, never a float.

## Authentication (wired through the UI BFF)

The browser never holds API tokens. Sign-in goes through
`POST /api/auth/session` (Next.js route handler), which calls the API and sets
httpOnly cookies:

| Cookie | Purpose | TTL |
| --- | --- | --- |
| `auctra_admin_access` | Short-lived access token (`at_…`) | 15 min |
| `auctra_admin_refresh` | Rotating refresh token (`rt_…`) | 7 days |

Server components and route handlers read the access token from cookies via
`apiRequestAuthed`. On `401` / `AUTHENTICATION_REQUIRED`, the client refreshes
once through `POST /api/v1/auth/refresh`, updates both cookies, and retries the
original request.

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/v1/auth/login` | `{ email, password }` → `{ accessToken, refreshToken }` |
| `POST` | `/api/v1/auth/refresh` | `{ refreshToken }` → new token pair |
| `POST` | `/api/v1/auth/logout` | `{ refreshToken }` |
| `GET` | `/api/v1/auth/me` | Profile + `permissions[]` |

BFF session route (`src/app/api/auth/session/route.ts`):

| Method | Path | Response |
| --- | --- | --- |
| `POST` | `/api/auth/session` | `{ profile }` on success; `{ error: "invalid" }` (401), `{ error: "rate_limited", retryAt }` (429), or `{ error: "unavailable" }` (503) |
| `DELETE` | `/api/auth/session` | Clears cookies; revokes refresh token when configured |

When `NEXT_PUBLIC_API_URL` is unset, sign-in returns `{ error: "unavailable" }`
(503). API rate limits map to `{ error: "rate_limited", retryAt }` (429).

## Dashboard metrics

`GET /api/v1/operations/workflowMetrics` (`candidate:review`) returns:

| API field | Dashboard label |
| --- | --- |
| `openReviewCaseCount` | “in the review queue” |
| `oldestOpenCaseAgeSeconds` | “Oldest received … ago” |
| `pendingCandidateCount` | “pending candidates” |
| `groupingConfidence.multiContributionCases` | “multi-source cases” |
| `groupingConfidence.singleContributionCases` | Detail on the multi-source card |

**No API (section hidden):** auctions within 7 days, saved drafts, reviewed/approved/rejected this week, median review time.

## Review queue list

`GET /api/v1/operations/reviewCases` is the operator queue. Default **`status=OPEN`** (UI: “To review”). There is no `PENDING_REVIEW` review-case status.

**On the live list today (`ReviewCaseSummaryOut`):** `reviewCaseId`, `reviewSubjectKey`, `caseType`, `status`, `catalogueActionIntent`, `canonicalPropertyId`, `version`, `openedAt`, `contributionCount`, `queuedContributionCount`, `hasConflicts`, `primarySourceCode`, `primaryObservedAt`.

**List projection:** the admin UI fills `propertyTitle`, `propertyType`, `city`, `addressLine`, `bankName`, `auctionStartsAt`, `auctionEndsAt`, `reservePrice`, `currency` from each case’s `GET /reviewCases/:id` `mergedDraft`. Those fields are not on the list response.

UI query (live list only): `status`, `caseType`, `sourceId`, `inbox=approval`, `cursor`, `limit`.

Search, bank/city filters, and STG- public ids are **not** on the live list.

Detail: `GET /api/v1/operations/reviewCases/:id` — property/auction on `mergedDraft`. Steward submit is `POST …/submit`. Approver actions are `POST …/decisions` (`APPROVE` / `REJECT` / `REQUEST_CHANGES`). Image thumbs come from `documents` with `mimeType` `image/*`.

Related (not the queue): `GET /api/v1/operations/candidates`. `GET /api/v1/operations/leads` is a stub.

## Super-admin catalogue (Issue 3)

Read-only Properties and Auctions for records that have passed the
**data-steward approval gate** (latest cycle, lowest-level approval step is
`APPROVED`). Other approval stages and website publication may still be
incomplete. Unapproved records are never returned.

Permission: `catalogue:read` **and** super-admin principal. Super-admin
already receives every permission code.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/operations/properties` | Steward-approved property list + cursor |
| `GET` | `/api/v1/operations/properties/:publicId` | Property detail + linked auctions |
| `GET` | `/api/v1/operations/auctions` | Steward-approved auction list + cursor |
| `GET` | `/api/v1/operations/auctions/:publicId` | Auction detail + linked property |

List query params:

- **Properties:** `q`, `city`, `propertyType`, `bankName`, `websiteState`
  (`NOT_PUBLISHED` \| `PUBLISHED` \| `REMOVED`), `sort` (`updatedAt` \|
  `nextAuctionAt`), `cursor`, `limit`
- **Auctions:** `q`, `auctionDateFrom`, `auctionDateTo`, `bankName`, `city`,
  `platform`, `status`, `sort` (`auctionStartsAt` \| `updatedAt`), `cursor`,
  `limit`

`q` matches title, address, bank, and display reference (`PRP-…` / `AUC-…`).
`:publicId` is the catalogue UUID. Display `reference` is derived for the UI.

`websiteState` is derived from `Property.status` plus publication timestamps
(`DRAFT` → `NOT_PUBLISHED`, `ACTIVE` → `PUBLISHED`, archived or unpublished →
`REMOVED`). `publicUrl` is set only when `websiteState` is `PUBLISHED`.

`overallApproval` is `{ completed, total }` from the linked review-case steps.
The UI is strictly read-only — no publish, edit, export, or bulk actions.

Publishing mutations (out of this issue) already exist:

`POST /api/v1/operations/properties/:id/publication` (`property:publish`).

## Domain statuses the UI types encode

- Property: `DRAFT` \| `ACTIVE` \| `ARCHIVED`
- Auction: `DRAFT` \| `SCHEDULED` \| `OPEN` \| `CLOSED` \| `CANCELLED`
- Review case: `OPEN` \| `APPROVED` \| `REJECTED` \| `SUPERSEDED`
- Candidate: `VALID` \| `INVALID` \| `DRAFT` \| `PENDING_APPROVAL` \| `APPROVED` \| `REJECTED` \| `DUPLICATE`

Source metadata on admin list rows: `sourceId`, `sourceCode`, `sourceUrl`,
`observedAt`, optional `crawlRunId` / `recordKey`.

## Configuration

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | API origin (e.g. `http://localhost:3000`). Required for sign-in. |
| `NEXT_PUBLIC_USE_FIXTURES` | Ignored by pages. Lists always call the API. |

## Open decisions

1. One general admin role in the UI versus API permissions `candidate:review`
   and `property:publish`. The session type already has `permissions: string[]`.
2. Publishing list: filtered property list versus a dedicated queue resource.
3. Review entity: API already chose review cases as the operator queue.
4. Approval-state transitions are not implemented in the UI; they remain an
   API-owned decision.
