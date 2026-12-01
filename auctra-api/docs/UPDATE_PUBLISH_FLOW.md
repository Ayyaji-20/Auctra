# Updates to live properties go through the publisher

Status: implemented (API + admin UI).

## Before this change

When an update case for a **published** property gets its final approval, the change is written to the property and the website changes immediately. No publisher is involved.

## Now

Approval only says the data is right. A **publisher** decides when it goes live.

```
Steward submits → approvers approve → "Approved · awaiting publish"
                                        │
               Publisher: property shows "Update ready" → Publish update
                                        │
                     Live property updated, case closed as Approved
```

## Rules

| Existing property | On final approval | On publish |
|---|---|---|
| Published (live) | Nothing is written. The case waits: **Approved · awaiting publish**. | **Publish update** writes the change to the property and the website. The case becomes Approved. |
| Approved, not published / unpublished / archived | As today: the property is updated right away. Nothing is live, so nothing leaks. | Normal Publish. |
| New property | As today. | As today. |

This applies to both **Update** cases (same portal listing) and **Extra source** cases (another portal matched to the property by address fingerprint). Both change an existing property.

Edge cases:
- **New portal data while the case is awaiting publish:** same as rule 3. The case goes back to the review queue with the audit record. Until publish, the case is still open, so a newer scrape always lands on it. Two pending updates can never pile up.
- **The property is unpublished while an update is waiting:** the next Publish applies the waiting update first.
- **The publisher finds a problem:** they click **Send back** and add a note. The case returns to the steward, like an approver's "Request changes", and the approval steps start again after resubmission. The live property stays unchanged.

## API

- `review_cases` gets one nullable column (one migration): `awaiting_publish_at`, set when final approval is deferred. The property is kept in `canonical_property_id`. The approver's note stays on the approval step and in the audit log.
- Document visibility choices can't be held for a live-property update. Sending them on that final approval returns `422 REVIEW_CASE_DOCUMENTS_NOT_DEFERRABLE` (the admin UI never sends them).
- **Final approval:** if the case's property is `ACTIVE`, record the approval steps as today, set `awaiting_publish_at`, keep the case open, write nothing to the property, and audit `REVIEW_CASE_AWAITING_PUBLISH`.
- **Publish:** `POST /operations/properties/:id/publication` with `PUBLISH`.
  - For a live property with a waiting update, it now means "publish update". It applies the case exactly as final approval does today, closes the case as `APPROVED`, re-syncs the website, and audits `PROPERTY_UPDATE_PUBLISHED`.
  - For a not-live property it publishes normally, applying any waiting update first.
- **Send back:** `POST /operations/properties/:id/publication` with `SEND_BACK_UPDATE` and a required `note`. It reopens the waiting case for the steward the same way "Request changes" does, clears `awaiting_publish_at`, and audits `REVIEW_CASE_SENT_BACK`. The steward sees the note as feedback from "Publisher".
- **Property list/detail:** `updateReady: true` when an approved update is waiting. This shows only after all approvals, never while the case is in review.
- **Case detail/list:** `awaitingPublish: true`.

## UI

**Approver (case pages)**
- Status badge: **Approved · awaiting publish**.
- Banner: **This updates PROP-x**, with "Already live. Goes live when a publisher publishes it." and a **View PROP-x** button.

**Publisher (properties)**
- List: a small **Update ready** tag next to "Published".
- Property page: an **Update ready** badge. In Actions, **Publish update** and **Send back** (with a note) are added; Unpublish/Archive work as today.
- Property page: the same **Changes since last approval** card the steward sees (Field · Before · Now), so the publisher knows what goes live.

**Steward**
- No change.

## Tests

- Final approval on a live property: the property is unchanged, the case is awaiting publish, the website still shows old data.
- Publish update: the property and website are updated, the case is APPROVED, and the audit record is written.
- New portal data while awaiting publish: the case is sent back to review.
- Send back: the case returns to the steward with the note, and the property is unchanged.
- Final approval on a not-published property: applied right away (unchanged behaviour).
