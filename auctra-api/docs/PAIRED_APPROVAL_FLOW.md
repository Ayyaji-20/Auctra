# Paired approval foundation

Status: Backend Steps 1–7 complete: storage, read-only workspace, scoped Save,
paired approval, scoped returns/rejections, paired submission and single-action
publication. UI integration remains separate.

## Review subjects

A review case remains the workflow container. Its existing approval steps remain
the configured group sign-offs. The versioned `review_cases.approval_state` JSON field
records property and selected-auction snapshots for each submitted cycle. No separate
subject table is used by the application.

Each cycle has at most one PROPERTY subject and one AUCTION subject. A different
auction must not replace a subject already reviewed in that cycle. Other linked
or historical auctions are outside that pair.

- `subjectKey` identifies the subject independently of catalogue materialization.
  Use a source-qualified identity where available, or a persisted internal identity
  for manually entered auctions. Never invent a source auction ID.
- `snapshotData` is the subject's reviewable content, including relevant document
  identities. Exclude temporary preview URLs and UI state.
- `contentHash` is the canonical SHA-256 of that snapshot, using the existing
  canonical hashing helper. It identifies content, not the source record.
- `revision` starts at 1 and advances when that subject's reviewable content changes.
  `cycle` identifies the submission round; they are separate concepts.
- `status` starts PENDING. APPROVED requires all applicable sign-offs for the
  reviewed content; it does not mean merely opening or continuing through a screen.
- REJECTED and CHANGES_REQUESTED can be recorded separately for each subject.

Subject creation, revision changes and decisions must be coordinated with case
version checks and audit events in the workflow services. A group sign-off must
not silently carry over to content that the group did not review. Binding those
sign-offs to reviewed subject revisions belongs to the approval implementation.

## Legacy compatibility

The new migration copies scoped evidence into `review_cases.approval_state`, preserving
IDs, revisions, hashes and timestamps. Existing `review_case_approval_steps` remain
the sign-off records. The former `review_case_subjects` table was dropped by
`20261028100000_drop_review_case_subjects_archive` after its rows were copied.

A legacy case with no scoped snapshots continues through the existing combined
case workflow. Missing evidence never becomes an approved empty pair. New paired
submissions establish explicit snapshots; reads do not initialize them.

## Boundaries for later steps

Continue, Back, Cancel and Review later record no decisions. Explicit Save persists
corrections without approving. Final paired approval must be transactional.
Rejecting either subject rejects the whole pair. Returning a subject for changes
leaves the other one unapproved. Publication is a separate single action
for the approved pair; Step 1 does not change publication behaviour.

## Shared workspace response (Step 2)

`GET /api/v1/operations/reviewCases/:id/approval-workspace` accepts the existing
human review or approval permission. Properties and Auctions use the same case ID
and response; no entry-point-specific workflow is created. It returns the existing
detail fields plus `workspace` with:

- Current case/candidate versions and approval cycle.
- Recorded subject IDs, keys, statuses, revisions, hashes and snapshots.
- Property, selected-auction and unassigned document previews. Shared checksums
  appear once; auction-only documents for a different source auction are excluded
  from the grouped previews. Legacy documents without scope are shown as property documents for backward compatibility.
- Current-cycle sign-offs, counts and eligible actor group IDs. Full history remains
  available in the existing `approval.items` field.
- Advisory action eligibility and stable blocker codes. These are not authorization
  tokens and do not replace the checks in mutation services.
- Current review-data issues and publication approval prerequisites. Even when the
  prerequisites pass, `PUBLICATION_CHECK_REQUIRED` prevents equating approval with
  publication eligibility or website visibility.

No scoped snapshots, decisions, audit events or duplicate flags are persisted by this
read. A changed case version/cycle during assembly returns `409 VERSION_CONFLICT`.
The original detail endpoint retains its existing behaviour. The Step 1 migration
must be deployed before using the workspace endpoint.

Missing subject evidence is `UNKNOWN`, with null ID/revision/hash/snapshot, and
blocks paired decision eligibility. Subject initialization belongs to submission
integration; it must never happen as a side effect of GET. New paired approval,
return and rejection operations are not introduced in Step 2.

Snapshots use `{ data, documentChecksums }`: JSON-serializable subject fields and
sorted, unique document checksums. Property review context includes unassigned
documents conservatively, without assigning them property ownership. Temporary
preview URLs, document order and UI state do not change a snapshot's content hash.
A stored snapshot/hash mismatch or a mismatch with the current draft blocks approval.

## Explicit wizard Save (Step 3)

`PATCH /api/v1/operations/reviewCases/:id/approval-workspace/draft` saves one
subject's corrections. Its strict request contains:

- `version`, `cycle`, `candidateId` and `candidateVersion` from the workspace.
- `subjectKind` (`PROPERTY` or `AUCTION`), `subjectId` and `subjectRevision`.
- `corrections` containing only the corresponding `property` or `auction` patch.
- The existing correction `reasonCode` and optional `reasonNote`.

The operation checks permissions, current group eligibility and all supplied
versions again. It preserves unrelated field selections and validates the corrected
candidate and merged review draft. Candidate, case, subject revision and audit
writes share one transaction; conflicts or invalid merged data roll them all back.
Concurrent saves with the same versions cannot overwrite each other.

During approval, Save preserves PENDING_APPROVAL, the cycle, submission timestamp
and existing sign-off rows. It refreshes only the edited pending subject's snapshot
and hash; it records no approval and does not publish. Binding approval decisions
to the reviewed revisions remains part of the later approval step. An initialized
auction cannot be replaced with another source auction during editing.

Legacy workspaces must supply explicit null subject ID and revision. Save leaves
their subject evidence UNKNOWN rather than creating evidence implicitly. Missing
subject initialization still blocks paired approval. A no-op Save makes no writes,
audit events or version changes. The response is the refreshed shared workspace.

Continue, Back, Cancel and Review later do not call this operation. Cancel discards
client edits; Review later returns to the originating table. The original candidate
correction endpoint retains its existing default field-selection behaviour.

## Final paired approval (Step 4)

`POST /api/v1/operations/reviewCases/:id/approval-workspace/approve` is the single
approval request made by the final wizard button. It requires approval permission
and a strict body containing:

- Current case `version` and approval `cycle`.
- `candidateVersions`: the exact queued candidate IDs and versions from the workspace.
- `subjects.property` and `subjects.auction`, each with `id`, `revision` and `contentHash`.
- The actor's `groupId` where needed, plus optional `reasonCode` and `reasonNote`.

The transaction rechecks current membership, configured group order, submission
state, candidate versions, both pending subjects, snapshot integrity, current draft
hashes, unresolved conflicts and materialization validation. It records the actor's
configured group sign-off for both subjects together. Neither subject becomes
fully APPROVED until all required groups have signed the current pair. The existing
Superadmin override signs every remaining configured group for the same pair.

Each sign-off is stored in `approval_signoffs` (one row per step version, written with
the `REVIEW_CASE_PAIR_STEP_APPROVED` audit) and binds the step version to both subject
IDs, revisions and hashes. Missing or stale evidence never counts as
a verified sign-off. The workspace exposes `matchesCurrentSubjects` alongside each
current sign-off and counts only verified sign-offs as completed. Existing approval
history remains available unchanged.

Completed paired workspaces display the approved subject snapshots: resolving all
candidates removes their queue contributions, so the legacy merged draft can become
empty. Snapshot integrity, subject approval and current-cycle evidence are still
required for approval prerequisites. This historical review content does not prove
that the current catalogue is publishable or visible; publication checks remain
separate. The original detail endpoint keeps its existing response behaviour.

Save does not delete old sign-offs or end the round. If reviewed content changes,
those sign-offs cease to verify the current pair. The affected group must review
again, following the configured order; a new sign-off appends evidence and advances
the existing step version. Previous audit evidence remains intact. Legacy sign-offs
are not silently converted into paired evidence.

Save and Approve acquire the same case row lock before writing. Every paired
decision also claims the case version, including intermediate group decisions.
The existing completion path may advance it again when closing the case or deferring
a live update. Clients must use returned versions rather than infer increments.
Stale/repeated requests return 409; they do not duplicate decisions. All sign-offs,
subject statuses, catalogue writes and audit events commit or roll back together.

After final sign-off, the existing catalogue completion rules apply. Updates to
live properties remain deferred for a publisher; approval does not activate or
publish a pair. Publication eligibility still requires its later dedicated checks.
The request cannot change a catalogue target, edit fields or publish records.

Cases with initialized subjects must use the workspace for approval and candidate
corrections; legacy endpoints return `REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED`.
Cases without subjects retain their existing legacy mutation behaviour, but the
new paired endpoint refuses approval until submission integration establishes both
subjects. This step adds no subject initialization or database migration.

The selected pair does not authorize additional auction observations. A case with
another queued auction is blocked with `REVIEW_CASE_MULTIPLE_AUCTIONS` before any
sign-off, since the legacy completion path would also materialize that auction.
The workspace reports this as a review-data issue. Those observations must first
be separated into explicitly reviewable pairs; broader submission handling remains
a later integration step.

This endpoint reviews a pair and therefore requires an auction. It does not define
a new approval/publication rule for standalone properties with no auction; their
wizard routing and policy remain an explicit integration decision.

## Scoped change requests and rejection (Step 5)

`POST /api/v1/operations/reviewCases/:id/approval-workspace/subject-decisions`
accepts the same versioned pair context as approval, plus `subjectKind` (`PROPERTY`
or `AUCTION`), `decision` (`REQUEST_CHANGES` or `REJECT`) and a required nonblank
`reasonNote` of at most 500 characters. It requires approval permission and current
group eligibility, including the configured ordering and current paired evidence.

| Action                   | Property subject   | Auction subject    | Case and queue                            |
| ------------------------ | ------------------ | ------------------ | ----------------------------------------- |
| Request property changes | CHANGES_REQUESTED  | Unchanged, PENDING | Open; return to steward                   |
| Request auction changes  | Unchanged, PENDING | CHANGES_REQUESTED  | Open; return to steward                   |
| Reject property          | REJECTED           | REJECTED           | Close rejected; resolve queued candidates |
| Reject auction           | REJECTED           | REJECTED           | Close rejected; resolve queued candidates |

These actions record no approval and make no catalogue or publication changes.
The property is not approved implicitly by reaching the auction screen. Rejecting
either subject rejects the pair; existing catalogue records and other historical
auctions are not rejected.

Change requests end the active paired review round,
clear its submission marker and return queued candidates to DRAFT without clearing
field selections. Current round steps are cancelled except the actor's rejection
step, when applicable. Prior paired sign-off audit evidence remains intact; it does
not count as an active approval after a return. Subject snapshots, revisions and
the unaffected subject's entire row remain unchanged by the decision itself.

The transaction rechecks the case, cycle, exact queued candidates and both stored
subject identities/revisions/hashes. It verifies current draft content for the
affected subject, and both subjects for a cascading rejection. Unlike approval,
requesting corrections or rejecting does not require valid materialization data or
a conflict-free unrelated subject. The same case row lock serializes these actions
with Save and Approve. All subject, case, candidate, step and audit writes roll back
together on failure; stale or repeated requests return 409.

`REVIEW_CASE_SUBJECT_CHANGES_REQUESTED` and `REVIEW_CASE_SUBJECT_REJECTED` audit
events contain the target scope, affected subjects, group/step, cycle, reasons and
before/after evidence. `approval.feedback` includes `subjectKind` and
`affectedSubjects`, so the steward can identify which details require attention.
Closed rejected pairs retain their verified snapshots in the workspace instead of
showing an empty draft after candidates are resolved.

The workspace now provides separate `editProperty` and `editAuction` eligibility.
Once a case has returned, a steward may explicitly Save CHANGES_REQUESTED or
pending subject corrections. Save advances the edited snapshot revision while
retaining CHANGES_REQUESTED; it neither resubmits nor approves. A REJECTED subject
cannot be reopened by editing. Legacy combined decisions are blocked for paired
cases, and legacy submission cannot discard the scoped outcomes: paired cases use
the submission endpoint below; the legacy route returns
`REVIEW_CASE_PAIRED_SUBMISSION_REQUIRED`.
Legacy cases without subject evidence keep their existing workflow.

## Paired submission and resubmission (Step 6)

`POST /api/v1/operations/reviewCases/:id/approval-workspace/submit` requires the
steward's existing review permission. Its strict body contains the current case
`version`, current `cycle` (including 0 before the first submission), exact queued
`candidateVersions`, previous `subjects.property` and `subjects.auction` references,
and an optional `reasonNote`. Each prior subject reference is either its exact
`id`, `revision`, `contentHash`, or all three explicitly null when absent. A client
cannot replace existing evidence with unknown markers.

The case row lock serializes submission with other workspace mutations. All queued
candidates must be DRAFT and the previous round must no longer be active. The
service validates the merged record, conflicts, one selected auction, and active
configured approval groups. A standalone property is refused by this paired route
with `REVIEW_CASE_PAIR_REQUIRED`; its separate policy is unchanged. Multiple auction
observations must first be separated. No HTTP or database mutation is needed to
move between wizard steps.

The transaction creates two fresh subject rows and configured group steps for the
next cycle, stores exact content/document snapshots, stamps submission, advances
case/candidate versions, and audits the submitted identities. Prior cycle subjects,
steps, reasons and evidence remain intact. Subject revision carries forward for
unchanged identity/content and advances when the content changes. A new identity
starts at revision 1. Source IDs are qualified by source and hashed into bounded
subject keys. Manual auctions receive a persisted internal UUID key, stable across
resubmission; no source auction ID is invented.

Approval retention is conservative and independent for each subject. It requires
an exact subject key and snapshot hash under the same canonical property, an
approved historical paired case with intact snapshots, matching configured group
IDs/levels, and durable paired sign-off evidence for every group. Missing legacy
ledgers, catalogue status alone, partial old rounds, changed content/identity or
configuration, and missing/malformed provenance do not produce retained approval.
An explicit CHANGES_REQUESTED subject always needs fresh review even if a steward
resubmits unchanged values. A REJECTED subject remains blocked with
`REVIEW_CASE_REJECTED_SUBJECT`; a fresh cycle cannot silently reopen it.

Retained approvals are stored in `retained_approvals` (with a
`REVIEW_CASE_SUBJECT_APPROVAL_RETAINED` audit) and record the source case/cycle/subject,
exact hashes and original reviewer identities, times and step IDs. Repeated
retention preserves that attribution. The workspace exposes `approvalRetained` on
each subject. Retention does not claim that the submitting steward performed an
approval. Fresh paired sign-offs record which subjects they approved, so an unchanged
retained auction is not represented as newly approved when only the property needs
review, and vice versa.

When both subjects retain complete approval, group evidence is carried using
`REVIEW_CASE_PAIR_STEP_CARRIED_FORWARD`; submission still leaves the case open and
performs no catalogue or publication write. An authorized approver must use the
explicit final action to complete the case. It records no duplicate group sign-offs.
When only one subject retains approval, group review continues for the other.

Save can edit a retained subject before completion, but any actual content change
advances its revision, changes its current status to PENDING and invalidates its
retention marker. A no-op Save leaves it intact. Scoped change requests or rejection
can likewise affect a retained subject in the new case without revoking the original
historical approval or changing published catalogue content. The unaffected subject
keeps its existing decision.

The paired route is explicit so existing legacy submission/decision clients and
standalone-property handling are not silently migrated. A legacy round already in
progress must first be returned through its existing workflow before the steward
submits a new paired round. No historic combined decision is inferred as separate
subject approval. The later UI integration will call this route for paired cases.
Once subjects exist, the legacy draft route also directs callers to scoped Save,
so it cannot bypass subject revisions or leave retained content out of sync.

Migration `20261025130000_index_accepted_review_subjects` adds only a partial index
for accepted subject key/content lookups. It updates no records or approval markers.

## Single-action publication (Step 7)

Both entry points use the existing publisher endpoint:
`POST /api/v1/operations/properties/:id/publication` with
`{ "action": "PUBLISH", "version": <current property version>,
"reviewCase": { "id": <case UUID>, "version": <case version> } }`.
The existing `property:publish` permission is required. The publisher performs one
action after approval; there is no publication wizard or separate auction button.
Property and auction catalogue detail responses expose `publicationReviewCase`
with the required ID/version; waiting-update previews also expose
`reviewCaseVersion`. Paired publication requires this context because a waiting
update does not yet advance the property version. Missing/stale/wrong context
returns `REVIEW_CASE_PUBLICATION_CONTEXT_CONFLICT` (409) without persisting any
changes. Legacy requests may omit it.

This branch uses `Property.status` as the shared website publication switch for
the property and its catalogue auctions. Auction status remains its source/domain
state (SCHEDULED, OPEN, CLOSED, etc.); it is not an approval or publication flag.
Step 7 retains this model and introduces no new publication enum or migration.

Paired catalogue materialization stores `publicationPair` in `review_cases.approval_record`
(also copied onto the `REVIEW_CASE_APPROVED` audit). It binds the case cycle, both exact subject references,
the actual property/listing/auction IDs, and a hash of the materialized property
and auction content. Database decimals, dates and bigint IDs are normalized before
hashing. Property publication metadata and timestamps are excluded, allowing an
unchanged approved pair to be unpublished and republished. The selected auction's
content and links remain bound; no source ID is fabricated for manual auctions.

Publication requires both subjects APPROVED with intact snapshots, the currently
configured active approval groups, and durable sign-offs matching the exact pair.
Retained subjects also require their original reviewer provenance. Missing ledgers
on a recorded paired submission cannot fall back to legacy approval. A missing or
malformed materialization binding, changed catalogue content or wrong auction link
returns `REVIEW_CASE_PAIR_NOT_PUBLISHABLE` (409). The selected auction must itself
pass existing publication completeness checks; another auction cannot substitute.

Waiting approved updates are checked against their current draft snapshots before
materialization. Case locking precedes property locking, matching approval write
order; the selected auction is also locked for the content check. Applying the
update, closing the case, publishing the pair, advancing the public snapshot and
writing publication audits happen in one transaction. Failure rolls all of them
back, leaving the previous published version intact. Search synchronization runs
only after commit and uses the complete property/auction/document projection.

Exact retries return the existing result without a second publication write.
Stale versions and changed waiting updates fail with 409. Publication audits record
the selected auction and subject references in addition to the existing property
publication evidence. Existing legacy publication and standalone-property policies
are unchanged; historic combined approvals are not relabelled as paired approvals.
Previously materialized paired cases without the new binding require a fresh
explicit review/materialization rather than an inferred approval backfill.

Verification covers manual/source auctions, both partial-approval combinations,
missing/changed evidence and catalogue content, owner configuration, retained
provenance, permissions, duplicate requests, unpublish/republish, live updates and
transaction rollback. No UI files or application database migrations are included.
