const REVIEW_PERMISSION = "candidate:review";
const APPROVE_PERMISSION = "candidate:approve";
const CATALOGUE_READ_PERMISSION = "catalogue:read";
const LEAD_READ_PERMISSION = "lead:read";
const ACCESS_MANAGE_PERMISSION = "access:manage";
const SUPER_ADMIN_GROUP = "SUPER_ADMIN";

function hasWildcard(permissions: string[]) {
  return permissions.includes("admin") || permissions.includes("*");
}

/** True when the session can review/correct candidates. */
export function canReviewCandidates(permissions: string[]) {
  return hasWildcard(permissions) || permissions.includes(REVIEW_PERMISSION);
}

/** True when the session can approve or reject cases. */
export function canApproveCandidates(permissions: string[]) {
  return hasWildcard(permissions) || permissions.includes(APPROVE_PERMISSION);
}

/** GET /operations/leads requires lead:read. lead:update does not grant read. */
export function canReadLeads(permissions: string[]) {
  return hasWildcard(permissions) || permissions.includes(LEAD_READ_PERMISSION);
}

/** GET /sources requires source:manage. */
export function canManageSources(permissions: string[]) {
  return hasWildcard(permissions) || permissions.includes("source:manage");
}

/** POST /properties/:id/publication requires property:publish. */
export function canPublishProperties(permissions: string[]) {
  return hasWildcard(permissions) || permissions.includes("property:publish");
}

/** Publishes and archives approved properties but takes no part in review or approval. */
export function isPublishOnly(permissions: string[]) {
  return (
    canPublishProperties(permissions) &&
    !canReviewCandidates(permissions) &&
    !canApproveCandidates(permissions)
  );
}

/** People and system admin screens require access:manage. */
export function canManageAccess(permissions: string[]) {
  return hasWildcard(permissions) || permissions.includes(ACCESS_MANAGE_PERMISSION);
}

/**
 * Catalogue routes: SUPER_ADMIN always; otherwise explicit catalogue:read.
 * candidate:approve and property:publish do not grant catalogue access.
 */
export function canAccessCatalogue(
  groupCodes: string[],
  permissions: string[] = [],
) {
  if (groupCodes.includes(SUPER_ADMIN_GROUP) || hasWildcard(permissions)) {
    return true;
  }
  return permissions.includes(CATALOGUE_READ_PERMISSION);
}
