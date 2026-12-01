# Update flow: UI changes

Status: revision 2 (after review of revision 1).

The API treats new portal data for an existing property as an **update**.

- Portal values overwrite the catalogue. Conflicts only happen when two portals disagree.
- New portal data during approval sends the case back to the review queue. This is audited as `REVIEW_CASE_APPROVAL_RESET`.
- Case details return the existing property's `reference` (e.g. `PROP-000016`) and `status`.

## 1. Review queue: intent lives in Checks

**Checks column:** an **Update** badge for update cases, next to the other checks (blocking, warnings, possible duplicate). If the case was sent back from approval, a **Re-check** badge also shows.

The Review ref cell goes back to showing just the reference and the source.

**Checks filter:** adds **Updates only** and **New only** options. The separate Type filter is removed.

## 2. Approval: "Update of PROP-x" notice

This is a banner in the same style as the possible-duplicate notice, with an **Open PROP-x** button linking to the property.

Title: **This updates PROP-x**, with a **View PROP-x** button. The second line depends on the property's status:

| Existing property | Second line |
|---|---|
| Published | Already live. Changes go live after approval. |
| Approved, not published | Not live yet. |
| Archived | Archived. Not on the website. |

**Where:** above the tabs on property and auction case pages (approvers). It is not inside the Approvals card.

**Steward review page:** only a plain **Update** pill in the header, with no banner and no link.

**Tables:** in Properties and Auctions, rows under Awaiting approval and Rejected get a small **Update** tag.

**Existing property page:** shows the approvals of its newest *approved* case. A pending update's steps never appear there.

## 2b. Steward: "Changes since last approval"

On the steward's review page for an update case there is one plain white card at the top of the form column: **Changes since last approval**. It lists the changes field by field:

Columns: Field · Before · Now (e.g. `Reserve price | ₹58,00,000 | ₹54,00,000`). Codes are shown readably (`DRAFT` → Draft) and areas include their unit.

- **Previous** is the value from the last approved run, i.e. what the catalogue has now. **Now** is what the portal sent this run.
  - Both come from the case detail's `union.fields` (`catalogueValue` vs `value`), so no API change is needed.
- Steward edits are not listed; it only shows what the portal changed.
- Clicking a row scrolls to that field in the form and focuses it.
- Fields with the same value on both sides are left out, e.g. `5400000` vs `5400000.00`.
- It is hidden for new properties and when nothing changed.
- No coloured backgrounds: just a white card with grey text and the field names as links.

## 3. Publisher desk: nothing about review

Publishers do not see review-queue state:
- the "Update pending" badge and the Publish/Republish lock note are removed;
- the API's `updatePending` field and the `409 PROPERTY_UPDATE_PENDING` publish block are removed.

Publish works as before. If an update is approved later, it applies to the property and goes live if the property is published.

## Out of scope

- A pick-a-portal choice when two portals disagree.
- An activity/evidence page that reads the audit records.
