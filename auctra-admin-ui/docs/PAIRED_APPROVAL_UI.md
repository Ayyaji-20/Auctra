# Paired approval UI

Branch: `feat/active-auction`. No commits are created by these steps.

## UI Step 1: API boundary — complete

The new workspace resource uses the existing authenticated server request client.
It provides typed calls for:

| Operation                | Method | Review-case endpoint suffix             |
| ------------------------ | ------ | --------------------------------------- |
| Load                     | GET    | `/approval-workspace`                   |
| Save one subject         | PATCH  | `/approval-workspace/draft`             |
| Submit/resubmit the pair | POST   | `/approval-workspace/submit`            |
| Final paired approval    | POST   | `/approval-workspace/approve`           |
| Request changes/reject   | POST   | `/approval-workspace/subject-decisions` |

Requests carry the rendered case/candidate versions, cycle and subject references.
Initial submission accepts explicitly null previous references; approval requires
known IDs, revisions and hashes. Save types restrict corrections to one subject
and pair null subject IDs with null revisions. UI-only officer aliases are excluded
from auction corrections; saves use the API's contact fields.

Responses retain backend document grouping, source references, retained approvals,
unknown subjects, sign-off owners, eligibility/blockers and scoped feedback.
The workspace adapter does not run the legacy normalizer, fill missing fields from
older observations, initialize subjects or fall back to legacy approval endpoints.
Missing/mismatched workspace envelopes produce a clear integration error. API
errors retain their status, code, retry classification and request ID.

The publication adapter now accepts the backend's review-case ID/version alongside
the property version, in one Publish request. Both catalogue detail types expose
`publicationReviewCase`, and waiting-update previews expose `reviewCaseVersion`.
Legacy callers retain their existing two-argument publication call. The screen
integration must pass paired context; the API rejects missing or stale context.

The shared wizard is connected to awaiting-approval case views in both catalogues.
Terminal cases retain their catalogue presentation; workspace errors are surfaced
without falling back to legacy approval actions.

## UI Step 2: Shared wizard and editing — complete

Open the same wizard from the awaiting-approval rows in Properties and Auctions.
Use the existing catalogue layouts, fields, document cards and return navigation.
The entry point changes only the return destination, never the approval rules.
Other tabs and ordinary catalogue views retain their current presentation.

- Start at **Step 1 of 2 — Property**, with property details and documents.
- **Continue to auction** changes local component state only; it saves no decision
  and makes no HTTP call. **Back to property** behaves the same way.
- **Step 2 of 2 — Auction** shows the selected auction, auction documents and a
  concise property summary. Unassigned documents remain identified as such.
- **Edit** exposes the existing form controls with explicit **Save** and **Cancel**.
  Save uses the scoped endpoint and returned revisions; Cancel makes no mutation.
  Editing does not end the approval round or approve either subject.
- **Review later** returns to the original table, including tab/filter context,
  without an approval, automatic save or queue-reordering request.

## UI Step 3: Decisions, submission and publication — complete

Connect final decisions through server actions using the displayed workspace
versions. **Approve property & auction** sends one paired approval request. It
records the actor's eligible group sign-off; it does not claim every group has
approved or publish the pair. Show Pending for undecided groups and preserve
existing valid retained approvals. Use backend eligibility rather than inventing
approval rules from catalogue or auction source status.

| Action                   | Recorded result                                         |
| ------------------------ | ------------------------------------------------------- |
| Request property changes | Property returned; auction unchanged                    |
| Reject property          | Property and paired auction rejected                    |
| Request auction changes  | Auction returned; property not implicitly approved      |
| Reject auction           | Auction rejected; property not implicitly approved      |
| Final paired approval    | Both reviewed together; required owners remain distinct |

Requests for changes and rejection collect the required reason. A stale workspace
must be reloaded for review; do not silently refresh versions and retry a decision.
The steward's submit action uses paired submission, preserving unchanged accepted
subjects. Legacy rounds and standalone properties follow explicit backend handling;
the UI must not fabricate identities or treat missing evidence as approval.

After all required approvals, expose one **Publish** action for the pair with its
property and review-case versions. There is no publication wizard or separate
property/auction publish action. Approval alone does not make the pair public.

Verify navigation without mutations, Save/Cancel, each scoped outcome, role-based
eligibility, stale versions, retained approvals, grouped documents and one-action
publication. Complete automated checks before requesting a browser sign-in.

## Review corrections

- Preserve Bank Admin, Finance Admin and Legal Admin display names; custom group
  names pass through. Approval rows and counts come from backend sign-offs only.
- Edit availability is separate from edit mode. Step navigation and decisions
  are disabled during editing or Save; returned workspace revisions drive later actions.
- Select the newest queued observation, with the backend ID tie-break, for scoped
  saves. Missing primary evidence causes an explicit error rather than a guess.
- Steward submission initializes paired subjects; initialized drafts use scoped Save.
- Older rounds with unknown subjects offer explicit return for resubmission.
  They cannot approve through the legacy endpoint or fabricate subject identities.
- Publication stays in the catalogue menu, with distinct property and review-case
  version counters. The approval wizard does not expose Publish.
- Removed unused duplicate menus, approval/publication controls and raw image-data
  fallbacks. Existing catalogue card styling and approver labels are retained.

Regression coverage includes primary selection, scoped Save, initial paired submit,
legacy recovery, publication context, route selection and rendered wizard labels.
