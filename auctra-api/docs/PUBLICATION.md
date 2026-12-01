# Publication

Start-to-end map: [END_TO_END_FLOW.md](./END_TO_END_FLOW.md).

Authorized publishers (`property:publish`) make an approved property public. The public list and detail read PostgreSQL directly ([PUBLIC_DISCOVERY.md](./PUBLIC_DISCOVERY.md)), so a status change is visible on the next request. There is no search index to update or repair.

## Property status

`properties.status` is the only live/hidden/retired flag:

- `DRAFT` — catalogue row created when the **final** approval step is approved; internal only. Approval never publishes.
- `ACTIVE` — listed in the public APIs (when it has a current auction)
- `ARCHIVED` — retired

The final approval step creates `DRAFT` (lower levels only unblock the next level). Approval never publishes. Publish sets `ACTIVE`. Unpublish returns to `DRAFT`. Archive sets `ARCHIVED`, which removes it from the public APIs.

## Endpoint

`POST /api/v1/operations/properties/:id/publication`

Publish:

```json
{ "action": "PUBLISH", "version": 1 }
```

Unpublish:

```json
{
  "action": "UNPUBLISH",
  "version": 2,
  "reasonCode": "OPERATOR_DECISION",
  "reasonNote": "optional"
}
```

`version` is **Property.version**. Exact replay of the same request returns the current state. A stale version returns `409 VERSION_CONFLICT`. Draft or incomplete properties return `422 PROPERTY_NOT_PUBLISHABLE`. Unpublish requires `reasonCode`.

**Approved updates to live properties.** When an update to an `ACTIVE` property is fully approved, it is not written straight away. The case stays open with `awaitingPublish: true`, and the property shows `updateReady: true` plus `pendingUpdate` (the before/now field values).
- `PUBLISH` writes the waiting update and closes the case as approved. A live property shows the change at once; a draft property is published with it.
- `{ "action": "SEND_BACK_UPDATE", "version": n, "note": "…" }` returns the case to the steward with the note. The property is unchanged. It returns `404 PROPERTY_UPDATE_NOT_WAITING` when nothing is waiting.
- New portal data while an update is waiting sends the case back to review.

Archive:

`PATCH /api/v1/operations/properties/:id/archive`

```json
{ "version": 2, "reason": "Withdrawn from catalogue" }
```

## What publish does

1. Checks the property is `DRAFT`, has an ACTIVE listing, a SCHEDULED/OPEN/CLOSED auction, required public fields, and no `isPublic` document that is not APPROVED.
   For paired approvals it also checks that every approver group signed off the current property and auction (`approval_signoffs`, `retained_approvals`) and that the live catalogue still matches `review_cases.approval_record`; otherwise `409 REVIEW_CASE_PAIR_NOT_PUBLISHABLE` (`pairPublicationEvidence.ts`, `pairCatalogueBinding.ts`).
2. Sets `properties.status = ACTIVE` and writes an audit event.
3. The property is listed from the next request. Its card uses the current auction that the auctions trigger keeps on the row (`current_auction_*`).

## What unpublish does

Catalogue rows stay. Status returns to `DRAFT`, while the unpublish actor, time, reason, and audit event are retained. It leaves the public list on the next request.

Public list/detail APIs read PostgreSQL `properties.status = ACTIVE` directly.
