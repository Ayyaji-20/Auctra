import { isApiError } from "@/lib/api/errors";

/**
 * Plain-language versions of system messages that reach a toast or dialog.
 * Already friendly copy is returned as written.
 */
/** For a version conflict after the page has already reloaded itself. */
export const STALE_RELOADED =
  "This listing was updated. It has been reloaded; check it and try again.";

const EXACT: Record<string, string> = {
  "Insufficient permissions": "You don't have permission to do that.",
  "Invalid cursor": "Couldn't load older activity. Try again.",
  "Pagination does not match these filters":
    "Those filters changed. Refresh the list and try again.",
  "Waiting update changed":
    "This listing was updated. Reload the page, then try again.",
  "Property version conflict":
    "This listing was updated. Reload the page, then try again.",
  "The paired publication review context is missing or changed":
    "This listing was updated. Reload the page, then try again.",
  "Property is not published": "This property isn't on the website.",
  "Property not found": "We couldn't find this property.",
  "Auction not found": "We couldn't find this auction.",
  "Review case cannot be edited while awaiting publish":
    "This listing is waiting to be published, so it can't be edited.",
  "Review case cannot be edited while approval is in progress":
    "This listing is in approval, so it can't be edited right now.",
  "Review case cannot be edited in its current state":
    "This listing can't be edited right now.",
  "Candidate cannot be edited while approval is in progress":
    "This listing is in approval, so it can't be edited right now.",
  "Candidate cannot be edited in its current state":
    "This listing can't be edited right now.",
  "Approval cycle changed or already completed":
    "This review already moved on. Reload the page.",
  "Review subject is not pending": "This step is already decided.",
  "No eligible approval step for this actor":
    "You don't have permission to decide this step.",
  "Approval cycle changed": "This review already moved on. Reload the page.",
  "This subject was not sent back for changes":
    "Only the section sent back for changes can be edited.",
  "Primary review candidate changed":
    "This listing was updated. Reload the page, then try again.",
  "No eligible approval step for editing":
    "You don't have permission to edit this.",
  "Review subject version conflict":
    "This listing was updated. Reload the page, then try again.",
  "Cannot replace the selected auction during editing":
    "The auction can't be swapped for a different one while you're editing.",
  "Review case changed while loading the approval workspace":
    "This listing was updated. Reload the page.",
  "Review case is already submitted":
    "This listing is already sent for approval.",
  "Review candidates are not ready for submission":
    "This listing isn't ready to send for approval.",
  "Review subject changed":
    "This listing was updated. Reload the page, then try again.",
  "Review subject snapshot is inconsistent":
    "This listing was updated. Reload the page, then try again.",
  "A rejected subject requires separate resolution before submission":
    "Resolve the rejected property or auction before sending this again.",
  "Both previous subjects are required":
    "This listing isn't ready to send for approval.",
  "Review candidates changed":
    "This listing was updated. Reload the page, then try again.",
  "Review case is not awaiting approval":
    "This listing isn't waiting for approval.",
  "Review subjects are not initialized":
    "This listing isn't ready to approve yet. Send it back so it can be submitted again.",
  "Reviewed content changed":
    "This listing was updated. Reload the page, then try again.",
  "Both property and auction are required":
    "The property and the auction both need to be filled in.",
  "Review candidate changed":
    "This listing was updated. Reload the page, then try again.",
  "Document checksum is already on this candidate":
    "That file is already attached.",
  "Ingestion candidate not found": "We couldn't find this listing.",
  "Candidate version conflict":
    "This listing was updated. Reload the page, then try again.",
  "Ingestion asset not found": "We couldn't find that file.",
  "Asset was not minted for admin upload":
    "Couldn't upload the file. Try again.",
  "Review case is not ready to send for approval":
    "This listing isn't ready to send for approval.",
  "Paired subjects require scoped submission integration":
    "Couldn't send this for approval. Try again.",
  "Review case version conflict":
    "This listing was updated. Reload the page, then try again.",
  "Review case cannot be updated in its current state":
    "This listing can't be edited right now.",
  "Use the paired workspace to save subject corrections":
    "Save these changes from the property or auction page.",
  "Use the paired approval workspace for initialized subjects":
    "This listing is in approval. Reject it from Properties or Auctions.",
  "Cannot edit inside an unresolved parent selection":
    "Resolve the matching listing before editing this one.",
  "Review evidence changed":
    "This listing was updated. Reload the page, then try again.",
  "Approval step changed": "This review already moved on. Reload the page.",
  "Review subjects changed":
    "This listing was updated. Reload the page, then try again.",
  "Record is busy, retry the request":
    "Someone else just updated this. Try again.",
  "Authentication required.": "Sign in to continue.",
  "Authentication required": "Sign in to continue.",
  "The API returned an invalid response.": "Something went wrong. Try again.",
  "Invalid upload request.": "Couldn't upload that file. Try again.",
  "Invalid asset kind.": "Choose a photo or a document.",
  "Missing file checksum.": "Couldn't read that file. Try again.",
  "Unable to upload this file.": "Couldn't upload the file. Try again.",
  "Review case not found.": "We couldn't find this listing.",
  "The paired approval workspace is unavailable. Reload before continuing.":
    "Couldn't open this review. Reload the page.",
  "Unable to load your account.": "Couldn't load your account. Try again.",
  "Review subjects are not initialized.":
    "This listing isn't ready to approve yet.",
  "Review subjects are not initialized. Return this case for resubmission.":
    "This listing isn't ready to approve yet. Send it back so it can be submitted again.",
  "Workspace has changed — reload before continuing.":
    "This listing was updated. Reload the page, then try again.",
  "Workspace has changed — close and reload before continuing.":
    "This listing was updated. Close this and reload the page, then try again.",
  "This pair is not eligible for approval.":
    "This property and auction can't be approved yet.",
  "Unable to confirm approval. Reload the workspace before retrying.":
    "Couldn't record the approval. Reload the page, then try again.",
  "Unable to confirm this decision. Reload the workspace before retrying.":
    "Couldn't save this decision. Reload the page, then try again.",
  "This case has no candidate to save.":
    "There's nothing to save on this listing yet.",
  "This case has no candidate to submit.":
    "This listing can't be sent for approval yet.",
  "This case has no candidate to approve.": "This listing can't be approved yet.",
  "Unable to save this candidate.": "Couldn't save these changes.",
  "Unable to submit this case.": "Couldn't send this for approval.",
  "Unable to record this decision.": "Couldn't save this decision.",
  "Unable to approve this pair.":
    "Couldn't approve this property and auction.",
  "Unable to return this round for paired review.":
    "Couldn't send this back for another review.",
  "Sign in with permission to edit this review.":
    "You don't have permission to edit this.",
  "Sign in with permission to view review activity.":
    "You don't have permission to view this activity.",
  "You do not have approval permission.":
    "You don't have permission to approve this.",
  "This review changed. Reload before continuing.":
    "This listing was updated. Reload the page, then try again.",
  "This review changed. Reload before saving.":
    "This listing was updated. Reload the page, then save again.",
  "This review changed. Reload before submitting.":
    "This listing was updated. Reload the page, then send it again.",
  "Listings separated. Now treated as independent unique properties in the queue.":
    "These listings are now separate.",
  "Update sent back to the steward.": "Sent back for changes.",
  "Property edited successfully.": "Changes saved.",
  "Removed from this case.": "File removed.",
  "File attached.": "File uploaded.",
  "Upload URL ready.": "Upload started.",
  "Decision APPROVE saved.": "Approved.",
  "Decision REJECT saved.": "Listing rejected.",
  "Decision REQUEST_CHANGES saved.": "Sent back for changes.",
  "Changes requested.": "Sent back for changes.",
  "Case rejected.": "Listing rejected.",
  "Case approved.": "Approved.",
  "An unexpected error occurred while saving.": "Couldn't save. Try again.",
  "Upload failed.": "Couldn't upload the file. Try again.",
  "Upload failed. Try again.": "Couldn't upload the file. Try again.",
  "This decision is not available for the current review.":
    "You can't take this action on this listing right now.",
  "Enter a reason between 1 and 500 characters.":
    "Add a reason, up to 500 characters.",
  "Reload this case before editing: no candidate is available.":
    "Reload this page before editing.",
  "Reload this case before editing: the subject reference is incomplete.":
    "Reload this page before editing.",
  "Unable to refresh files. Reload before making further changes.":
    "Couldn't refresh the files. Reload the page before making more changes.",
  "Saved. Approval decisions are unchanged.":
    "Saved. Existing approvals are unchanged.",
  "Saved. Still awaiting your approval.":
    "Saved. This still needs your approval.",
  "Unable to load older activity. Please try again.":
    "Couldn't load older activity. Try again.",
  "Unable to confirm publication. Reload this page to check its status before retrying.":
    "Couldn't confirm publishing. Reload the page and check the status before trying again.",
  "Property unpublished.": "This property is no longer on the website.",
  "Unable to publish this property.": "Couldn't publish this property.",
  "Unable to unpublish this property.":
    "Couldn't take this property off the website.",
  "Unable to send this update back.": "Couldn't send this back for changes.",
  "Unable to archive this property.": "Couldn't archive this property.",
  "Unable to edit this property.": "Couldn't save these changes.",
  "Unable to save selections.": "Couldn't save these selections.",
  "Unable to separate listings.": "Couldn't separate these listings.",
  "Unable to remove this file.": "Couldn't remove this file.",
  "Unable to start this upload.": "Couldn't start the upload. Try again.",
  "Unable to attach this file.": "Couldn't attach this file.",
  "Unable to save these changes.": "Couldn't save these changes.",
};

/** Rewrites a notice when it still uses internal wording. */
export function friendlyNotice(message: string): string {
  const text = message.trim();
  const known = EXACT[text];
  if (known) return known;
  if (/^Storage upload failed\b/i.test(text)) {
    return "Couldn't upload the file. Try again.";
  }
  const decision = /^Decision ([A-Z_]+) saved\.$/.exec(text);
  if (decision?.[1] === "REJECT") return "Listing rejected.";
  if (decision?.[1] === "REQUEST_CHANGES") return "Sent back for changes.";
  if (decision?.[1] === "APPROVE") return "Approved.";
  if (decision) return "Saved.";
  return text;
}

/** Copy for API error codes whose message has no specific wording above. */
const BY_CODE: Record<string, string> = {
  VERSION_CONFLICT: "This listing was updated. Reload the page, then try again.",
  SEARCH_UNAVAILABLE: "Search is temporarily unavailable. Try again in a minute.",
  SOURCE_LISTING_ALREADY_EXISTS:
    "Another approval created this listing at the same moment. Reload the page to see it.",
  CANDIDATE_NOT_MATERIALIZABLE:
    "Fill in the required property and auction details; this listing has to keep passing the approval checks.",
  FORBIDDEN: "You don't have permission to do that.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

/**
 * Plain-language text for a thrown error: specific wording for a known message first,
 * then wording for its error code, then the API's own message (or the fallback).
 */
export function friendlyError(error: unknown, fallback: string): string {
  if (!isApiError(error)) return friendlyNotice(fallback);
  const byMessage = friendlyNotice(error.message);
  if (byMessage !== error.message.trim()) return byMessage;
  return BY_CODE[error.code] ?? byMessage;
}
