# Admin UI filter / hardcoding audit

Package: `auctra-admin-ui`. Scope: Review, Properties, Auctions, Publisher desk, Dashboard, Review form reference data.

**One-line rule:** the API decides what’s in the list and what filter options exist; the UI only displays and sends the chosen filters.

**Authorization rule:** permissions decide what an admin can see and what data they can access. The UI may hide irrelevant widgets, but the API must still enforce authorization.

Status legend: `OPEN` · `FIXED` · `OK` (leave alone) · `DEFERRED`

---

## Already OK — don’t “fix”

| Area | Behavior | Status |
|------|----------|--------|
| Publisher desks | [`publisher-desk.ts`](../src/lib/catalogue/publisher-desk.ts) passes `desk=` to `listCatalogueProperties` — classification is server-side | OK |
| Review queue list | Filters + cursor via API (`listReviewCases` / `toListQuery`) | OK |
| Awaiting / rejected case tabs | Separate `reviewCases` queries, not client re-bucket of one big list | OK |
| Property types filter | From `getOperationsReferenceData()` | OK |
| Review city/bank facets | From `includeFacets` on reviewCases (correct for Review) | OK |
| Catalogue query params | `q`, `city`, `bankName`, `websiteState`, `status`, `platform`, `desk` sent to API | OK |
| Fixtures | [`lib/api/fixtures/catalogue.ts`](../src/lib/api/fixtures/catalogue.ts) + client filter helpers are test-only | OK |
| Display label maps / sort mirrors | OK if kept in sync with API enums | OK |

---

## High — must fix

| ID | Issue | Fix | Status |
|----|-------|-----|--------|
| H1 | Properties / Auctions **All** tab merges awaiting cases + catalogue client-side | All = one API list; keep Awaiting as its own tab | FIXED |
| H2 | Auctions **Published** lists properties, not auctions | `listCatalogueAuctions` with `published=true` (property ACTIVE + auction SCHEDULED/OPEN) | FIXED |
| H3 | Catalogue city/bank options from Review OPEN facets | Catalogue/auction `includeFacets` | FIXED |
| H4 | Sources gated on `source:manage`; platforms from current page | `GET /sources/readable`; auction facets for platforms | FIXED |
| H5 | Invented `approvalTotal: 3` on case rows | Use API `overallApproval`; hide when absent | FIXED |
| H6 | Dashboard persona branching / wrong gates / aggregates | Permission → widget matrix; API enforces; no unauthorized calls | FIXED |

---

## Medium — should fix

| ID | Issue | Fix | Status |
|----|-------|-----|--------|
| M1 | Hardcoded case-type / checks dropdowns | Case types from reference-data; checks stay documented API boolean map | FIXED |
| M2 | Tab labels invent desks (e.g. Review “Approved” = PENDING_APPROVAL) | Align labels with API meaning | FIXED |
| M3 | Hardcoded website/auction status option lists | Drive from reference-data | FIXED |
| M4 | Publishing action rules client-side | Prefer `publishingStatus` from API (no `allowedActions` this pass) | OK / defer |
| M5 | Reject / unpublish reason picklists hardcoded | Load from reference-data | FIXED |
| M6 | Silent FALLBACK reference-data + hardcoded geo/legal | Extend API; fail closed in prod | FIXED |
| M7 | State guessed from address text | Use API `state`; stop parsing | FIXED |
| M8 | Dashboard by-source counts over preview page | API `sourceCounts` aggregate | FIXED |
| M9 | Sidebar badge = sum of three totals | Document as nav hint | FIXED |

---

## Tab → API query map

### Properties (`/admin/properties`)

| URL `tab` | List source | Query |
|-----------|-------------|-------|
| `all` | Catalogue only | `listCatalogueProperties` (no invent merge) |
| `awaiting` | Review | `pendingApprovalQuery` |
| `not-published` | Catalogue | `websiteState=NOT_PUBLISHED` |
| `published` | Catalogue | `websiteState=PUBLISHED` |
| `removed` | Catalogue | `websiteState=REMOVED` (label: Unpublished) |
| `rejected` | Review | `approvalRejectedQuery` |

Publisher-only: `desk=all|published|ready|unpublished|archived`.

### Auctions (`/admin/auctions`)

| URL `tab` | List source | Query |
|-----------|-------------|-------|
| `all` | Auctions only | `listCatalogueAuctions` |
| `awaiting` | Review | `pendingApprovalQuery` |
| `published` | Auctions | `published=true` |
| `closed` | Auctions | `status=CLOSED` |
| `withdrawn` | Auctions | `status=CANCELLED` (label: Cancelled) |
| `rejected` | Review | `approvalRejectedQuery` |

### Review queue

| Tab label | URL | Query intent |
|-----------|-----|--------------|
| To review | default / `status=OPEN` | `primaryCandidateStatus=DRAFT`, `hasRequestedChanges=false` |
| Needs correction | `view=needs-correction` | DRAFT + requested changes |
| My drafts | `view=my-drafts` | `view=my-drafts` |
| Rejected | `status=REJECTED` | Steward reject (`hasApprovalSteps=false`) |
| Submitted for approval | `status=APPROVED` | `primaryCandidateStatus=PENDING_APPROVAL` (not case APPROVED) |

---

## Dashboard Permission Matrix (H6)

| Widget | Required permission | API protected? | UI protected? | Data scoped? | Tests? |
|--------|---------------------|----------------|---------------|--------------|--------|
| Review Queue / pending / blocking | `candidate:review` | Yes (`reviewCases`) | Yes | Via API filters | Required |
| Approval workload | `candidate:approve` | Yes (`inbox=approval` / approve) | Yes | Via API | Required |
| Catalogue overview | `catalogue:read` | Yes (`/properties`, `/auctions`) | Yes | Steward desk | Required |
| Publishing overview | `property:publish` | Yes (`desk=` / publication) | Yes | Publishing desk | Required |
| Lead overview | `lead:read` | Yes (`/leads`) | Yes | Via API | Required |
| Source / scraper health | `source:manage` | Yes (`/sources`) | Optional widget | Via API | Optional go-live |
| Access management | `access:manage` | Yes (access routes) | Optional widget | Via API | Optional go-live |
| Intervention (stale listings) | `candidate:review` (align UI; API already) | Yes (`sourceListings`) | Align with API | Via API | Required |

**Composition:** widgets are additive from the permission set. Super Admin sees all widgets because the principal has all permissions — not a separate dashboard code path.

**Calls:** permission check → render widget → call that widget’s API only.

**Aggregates:** every dashboard metric is API-owned (`total` / facets / `sourceCounts`), never a count of preview rows.

**Endpoint shape:** prefer domain list/`total` + facets (Option A) unless layout duplication forces a thin summary helper. Do not invent a giant `/dashboard` unless needed.

---

## API gaps (server)

| Gap | Notes |
|-----|-------|
| `published=true` on auctions list | Required for H2 |
| Catalogue facet `platforms` = `source.code` | Must match `platform=` filter |
| Reference-data: states, possession, ownership, reason codes, websiteStates, caseTypes | M1/M3/M5/M6 |
| Review `sourceCounts` on `includeFacets` | M8 |
| `/sources/readable` | Exists — UI must use it (H4) |
| Catalogue `includeFacets` | Exists — UI must use it (H3) |
| `overallApproval` on review list rows | Exists — UI must use it (H5) |

---

## Recommended fix order

1. H1 stop All-tab client merge  
2. H5 stop inventing approvalTotal: 3  
3. H2 Auctions Published real auctions  
4. H3/H4 catalogue + source/platform facets  
5. H6 dashboard permission matrix + composition  
6. M1–M7 reference-data / labels / reasons / state  
7. M8 aggregates · M9 sidebar docs  
8. Full verification  

---

## Changelog

| Date | Change |
|------|--------|
| 2026-10-05 | Initial audit written from code review (pre-implementation) |
| 2026-10-05 | Implemented H1–H6 and M1–M9; statuses marked FIXED |
