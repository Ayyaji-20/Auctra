# Admin UI review and plan (2026-10-29)

Branch: `refactored-ui` (from `feat/active-auction`), paired with the API's `refactored-branch`.
Scope: `auctra-admin-ui` (Next.js 16, 249 files, ~28k lines) against the rewritten `auctra-api`.
Baseline on `feat/active-auction`: typecheck clean (only stale `.next/types`), lint 0 errors /
39 warnings, tests 320/322 — the 2 failures are `PairedApprovalWizard.test.tsx` expecting the
old "Edit details" label.

Each phase is one reviewable change set; you commit after each. "API" marks phases that also
change `auctra-api`.

## Backend rewrite vs this UI (refactored-branch compared with the API's feat/active-auction)

Routes, request schemas and response types are unchanged (the permission checks moved into
shared helpers but allow the same callers). Behaviour the UI now meets:

| Change | UI today | Plan |
|---|---|---|
| Review-case lists add `totalCapped` (totals stop at 10,000). Workflow lists count exactly | Shows "of 10000" as exact | N1 |
| Review-case navigation returns `503 SEARCH_UNAVAILABLE` when search is down (no Postgres fallback) | Prev/next silently hidden; extra fallback list call that also fails | R8 |
| Property edit: `422 CANDIDATE_NOT_MATERIALIZABLE` (edit would fail approval rules), `409` on concurrent edit | 409 mapped; 422 shown as the raw API message | Phase 3 copy |
| Send update back now checks the property version (`409`) | UI already sends `property.version`; message mapped | — |
| Approval race creating the same listing: `409 SOURCE_LISTING_ALREADY_EXISTS` (was 500) | Raw message | Phase 2 copy |
| Feedback cards for decisions made before the rewrite show the recorded group instead of "Super Admin" | Display only | — |
| Separate keeps the latest listing and bumps the version once | Separate is not called by the UI | — |

The UI maps errors by **message text** (`lib/ui/friendly-notice.ts`), not by `error.code`. New API
messages fall through as raw text. Mapping by code is part of phase 4.

## Findings that need fixing (verified in code)

### Session and auth
| # | Problem | Where |
|---|---|---|
| A1 | Refreshing during a page render rotates the refresh token on the API but cannot save the new one (Server Components cannot set cookies). The browser keeps the used token; the next refresh fails and the operator is logged out | `src/lib/api/server-session.ts:136-160`, used by `getSessionAccess`, `apiRequestAuthed` |
| A2 | The proxy refreshes with no de-duplication: a page load plus link prefetches race on the same refresh token; all but one are sent to /login | `src/proxy.ts:65-72` |
| A3 | Every operator shares one refresh rate-limit bucket (the API sees the Next server's IP), so A2 failures across users can rate-limit everyone | `auctra-api/src/modules/auth/login.service.ts:65` |
| A4 | Sidebar uses the permissions saved in localStorage at login, not the live session; group changes don't show until sign-out | `src/stores/auth-store.ts`, `Sidebar.tsx:78-85` |
| A5 | After login the user always lands on /admin; the `?from=` deep link is ignored | `SignInForm.tsx:60` |
| A6 | File download proxy fetches any `*.amazonaws.com` / `*.cloudfront.net` URL and echoes error messages | `src/lib/files/download-proxy.ts:49-52` |
| A7 | IDs put into API paths without `encodeURIComponent` | `resources/review-cases.ts`, `publications.ts`, `properties.ts`, `auctions.ts`, `candidate-upload.ts` |

### Review and approval
| # | Problem | Where |
|---|---|---|
| R1 | Approvers without `catalogue:read` (the seeded Legal/Bank/Finance groups) get the legacy Approve/Request changes/Reject buttons, which the API refuses for paired cases (409) | `review/[id]/page.tsx:255-262`, `ReviewDraftProvider.tsx:251-276` |
| R2 | Reject / Request changes never recover from 409: the dialog keeps resending the stale version until a manual reload | `RejectDialog.tsx`, `RequestChangesDialog.tsx`, `actions.ts:32-37` |
| R3 | A thrown server action leaves the "Saving…/Rejecting…" overlay up until reload (no try/finally; two actions fetch outside their try) | `ReviewDraftProvider.tsx:429-527`, dialogs, `actions.ts:143,171` |
| R4 | Every 409 is treated as "listing was updated, reload" — including structural errors a reload won't fix | `approval-actions.ts:51-54` |
| R5 | The provider guesses the next case version (+1) instead of reading it from the response | `ReviewDraftProvider.tsx:366,442`, `actions.ts:183` |
| R6 | After a subject reject, a failed "next case" lookup shows "Approval saved" | `PairedApprovalWizard.tsx:413-417,610-613` |
| R7 | Queue "Next" invents a numeric cursor when `nextCursor` is null; the API cursor is opaque, so the link breaks | `ReviewQueuePagination.tsx:26-27` |
| R8 | Search down (503) is shown as a generic error or silently hides prev/next; the detail page also makes a useless fallback list call | `review/[id]/page.tsx:281-292`, list pages |
| R9 | Steward save on a paired case is two separate API calls; if the second fails the first is saved but the page keeps old versions | `actions.ts:91-105` |

### Catalogue
| # | Problem | Where |
|---|---|---|
| C1 | Detail-page "not found" check matches the raw message after it was already rewritten, so a deleted property shows a generic error instead of 404 | `properties/[publicId]/page.tsx:63`, `auctions/[publicId]/page.tsx:45` |
| C2 | Unpublish / send back / archive have no try/catch; a failed action leaves all buttons disabled | `PropertyPublicationMenu.tsx:136-210` |
| C3 | If reference data fails to load, Unpublish shows no reasons and can never be submitted, with no explanation | `properties/[publicId]/page.tsx:96-98` |
| C4 | Desktop auctions filter has no "date to" field and drops it from the URL | `AuctionsToolbar.tsx` |
| C5 | Notes over 500 characters are rejected by the API (no `maxLength`); notes and errors carry over between dialogs | `PropertyPublicationMenu.tsx` |

### Counts
| # | Problem | Where |
|---|---|---|
| N1 | `totalCapped` is ignored everywhere ("of 10000" shown as exact) — review queue, tab counts, dashboard, mobile counts | `types.ts:719` `Paginated`, pagination components |
| N2 | Sidebar Properties/Auctions badges show the whole catalogue size — **kept as is (your decision)**. "Unassigned leads" counts all leads and Intervention counts stale listings for blank pages | `lib/admin/queue-badges.server.ts:43-56` |

## Cleanup (no behaviour change)
- **`operations_catalogue` is unused by the UI.** Every list, count and badge reads the workflow index. The old list/summary client functions, their 628-line fixture file and tests can go; the API can then drop `GET /operations/properties|auctions` list/summary (non-workflow), `/properties/waiting-updates` if unused, and the index (API).
- Dead code: unused server actions (`saveReviewCaseDraftAction`, `separateReviewCaseAction`, document upload actions), 7 unused components/modules, unused exports, `getSessionPermissions`, `filterReviewQueue`.
- Duplicates worth one helper each: cookie set/clear (×3), refresh call (×2), 401 check (×2), review-case search-param mapping (×2), 409/overlay/toast handling (×3–4).
- Fix the 2 stale wizard tests; clear the stale `.next/types`.

## Not planned unless you ask
- Splitting the large components (wizard 694 lines, draft provider 583, dashboard page 479, detail panels 500–636) purely for size. They get touched where a bug fix needs it.
- Placeholder pages (api-clients, bank-operators, ground-staff, intervention, leads, unassigned-leads, users, reference-data) stay as they are.
- Removing the legacy `/submit` and `/decisions` endpoints: needs the API to support no-auction cases and the steward's whole-review reject in the paired workspace first.

## Proposed phases
1. **Session (done)** — A1–A7: tokens rotate only in the proxy, server actions and route handlers
   (never while a page renders); one rotation per refresh token shared by parallel requests
   (`lib/auth/refresh.ts`); the access cookie expires a minute before the token; a rejected session
   goes through `/login?expired=1&from=…` (one refresh, then sign-in); sidebar and greeting use the
   live profile; sign-in returns to `from`; downloads limited to S3 hosts; IDs encoded in API paths;
   the operator's IP is forwarded on login/refresh. A3 needs no API code: set `TRUST_PROXY` on the
   API to the UI server's address and have the reverse proxy in front of the UI send `X-Real-IP`.
2. **Review and approval (done)** — approvers without catalogue access are sent to the paired
   wizard (the case page admits anyone who can approve); actions report `stale` only for
   `VERSION_CONFLICT` and the dialogs reload on it; every action clears its overlay on failure;
   case versions come from the server, not +1 guesses; a half-saved paired edit reloads the page;
   neutral toast when the next listing can't be found; queue Next uses only API cursors; the
   detail page no longer makes a fallback list call; review totals show "10,000+" when capped
   (tabs, pagination, mobile count, live filter count); copy for the search-down and
   listing-race messages; the two stale wizard tests now look for the "Edit" button.
3. **Catalogue and counts (done)** — detail and case pages detect "not found" from the 404 status
   (`loadResult.notFound`); unpublish / send back / archive share one handler that always clears the
   overlay, reloads on `VERSION_CONFLICT` (publish too) and resets note, reason and error when a
   dialog opens; notes capped at the API's 500 characters; a clear message (and disabled button)
   when unpublish reasons failed to load; desktop auctions filter has "date to"; friendly copy for
   the property-edit 422. Catalogue lists read the workflow index, which counts exactly, so they
   need no "10,000+"; Properties/Auctions badges stay as totals.
4. **Cleanup (done)** — UI: removed the old-index list/summary clients, their fixture filters and
   tests, the 628-line fixture file (its one used block moved to `test/helpers`), unused server
   actions and API client functions, 7 unused components/modules, unused exports; one helper each
   for session cookies, the 401 check and the review-case filter params; errors mapped by exact
   message, then by code (`friendlyError`), then the API's text. API: `operations_catalogue` retired
   — `GET /operations/properties` and `/auctions` lists removed, `/summary` always uses the workflow
   index, the index's sync/rebuild code, `sync:catalogue` and `ELASTICSEARCH_CATALOGUE_INDEX` gone;
   `es:reset` deletes the old index if present.
5. **Legacy approval endpoints** (later, by decision; API + UI) — paired path for no-auction cases and steward reject, then delete `/submit` + `/decisions`.

Verification after each phase: `npx tsc --noEmit`, `npx eslint`, `npx vitest run`; for flows, run the UI against the local API and click through the touched screens.

## Structural refactor (decided 2026-10-29: all four, before the deploy)

Same screens and behaviour; each phase verified with tests, a production build and browser checks.

6. **Design tokens (done)** — the 885 raw hex classes (53 values, 80 files) now use named tokens
   from one `@theme` palette in `src/app/globals.css`: `ink-25…900` greys, `brand` + hover/active/
   tint/track, `error`, `success`, `warning`, `info`, `attention`, `violet-tag` scales, and role names
   for one-offs (`reject`, `sheet-handle`, `viewer-*`). Three near-duplicates (ΔE < 2) merged into the
   grey scale. Computed colours of every element on 7 key pages match before/after (only the mobile
   search box moved from #f9fbfb to #f9fafb). `test/unit/design-tokens.test.ts` fails on any new raw hex.
7. **Feature folders (done)** — `src/features/` holds `catalogue` (list loading, params, tabs,
   pagination), `review` (queue, draft, case screen, media), `record-detail` (property/auction detail
   models and panels), `approval` (paired wizard, sign-offs, activity), `properties`, `auctions`,
   `dashboard` and `session`, each with its components, `lib`, `api` and server actions. Imports only
   go one way: shared → catalogue/session → review → record-detail → approval/dashboard →
   properties/auctions (auctions may use properties). `app/` pages stay thin. App-shell code that
   counts every queue lives in `app/admin/_lib`. Tests mirror the source tree. The Properties and
   Auctions pages are now `PropertiesListPage` / `AuctionsListPage` over one shared
   `CatalogueWorkflowPage`.
8. **Shared building blocks (done)** — `components/shared/MobileFilterControls.tsx` (`FilterSheet`
   with the live "Show N" preview, `MobileSearchForm`, `MobileSortForm`, `HiddenFields`,
   `FilterField`, `filterOptions`) now drives the Properties, Auctions and Review-queue mobile
   filters (962 → ~560 lines, same classes); `CatalogFilterSelect` moved to `components/shared`.
   `showSavingOverlay` / `hideSavingOverlay` / `navigateUnderOverlay` in `stores/ui-store.ts` replace
   the hand-built overlay → navigate code in the reject, request-changes, approve, submit and
   next-listing flows. `failedPage()` (`components/shared/failed-page.tsx`) replaces the repeated
   not-found / error block on the six detail and case pages. A generic "run a mutation" wrapper was
   not added: each flow reports errors differently (inline vs toast), so it would hide more than it saves.
9. **Split big components (done)** — `lib/api/types.ts` → `lib/api/types/{common,session,review,
   catalogue,approval,activity}.ts`, imports point at the file they need (no barrel); 6 unused types
   deleted. Rules moved out of components into tested pure functions:
   `review/lib/draft-access.ts` (edit/submit/decide) and `field-conflicts.ts` from the draft
   provider (651 → ~530); `approval/lib/wizard-media.ts` plus `PairedApprovalStepViews.tsx` from the
   wizard (685 → 402); `dashboard/lib/access.ts`, `dashboardCards()` and `load-dashboard.ts` from the
   dashboard page (479 → 171); `record-detail/lib/auction-approvals.ts` and `AuctionApprovalsCard.tsx`
   from the auction panels (636 → 381); `properties/lib/publication-actions.ts`,
   `PublicationNoteDialog.tsx` and a `MenuItem` from the publication menu (466 → 348; the overlay's
   "done" label is passed in, not guessed from the pending text). `property-detail-panels.tsx` stays:
   four independent ~120-line cards.

## Bugs and findings during phases 7–9

- **Stale edits overwrote another operator's save (fixed).** External review of `a15b8f6`. After a
  version conflict the draft provider reloaded, adopted the new versions and kept the edited form.
  The retry then diffed the form against the *new* server draft, so every field the other operator
  had changed looked like a local edit and was sent back with the old value. Now edits are always
  diffed against the draft they were made on (`features/review/lib/draft-rebase.ts`). When a refresh
  brings someone else's changes while you have edits, a notice blocks save/submit/approve/file
  removal and the form until you choose **Discard my edits** or **Keep my edits on their version**
  (only your changed fields are laid over theirs; fields you both changed are named). Version-only
  moves (your own save, another sign-off) keep your edits silently. Regression:
  `test/unit/features/review/lib/draft-rebase.test.ts` (two editors, one listing).
  `PropertyEditProvider` never adopts a newer version, so it can't hit this; a conflict there just
  fails.
- **API `c72aba8` removes the list routes the staging UI uses (open, deploy step).** Staging UI
  `14246531` calls `GET /operations/properties` and `/operations/auctions` from the sidebar layout,
  the dashboard and both list pages. This UI no longer does. The API and this UI must ship
  together and roll back together. Before rolling the API back, keep the `operations_catalogue`
  index (don't delete it in the deploy) and run the old `sync:catalogue` so its lists aren't stale.
  The alternative is compatibility routes in the API; it's not done, because the old index is
  retired.
- **Auctions mobile filters: dates didn't update "Show N auctions" (fixed).** Only the dropdowns
  asked for a new count; the two date inputs now do too.
- **Review queue mobile filters dropped `caseType` (fixed).** The sheet form had no `caseType`
  field, so applying filters removed a case type that was in the URL (the search box and sort kept
  it). It is now carried through. The unused `caseTypes` props and the reference-data request the
  review queue made on every load only to feed them are gone.
- **"Reload the page" after the page already reloaded (fixed).** On a version conflict the reject,
  request-changes, approve and save flows reload the listing themselves but still told the user to
  reload. They now say "It has been reloaded; check it and try again" (`STALE_RELOADED`).
- **Dashboard fetched the same review-queue query twice (fixed).** The "to review" count and the
  "Queue by source" facets were two identical requests; now one request with facets.
- Dead code: `ReadOnlyField.tsx` and `lib/api/resources/workflow-metrics.ts` were unused and have
  been deleted.
