import type { Principal } from './principal'
import { Permission } from '../modules/access/permissions'

export function hasPermission(
  principal: Principal,
  permissionCode: string
): boolean {
  if (principal.identityType === 'HUMAN' && principal.isSuperAdmin) {
    return true
  }
  return principal.permissions.includes(permissionCode)
}

/** What the actor may do in the review workflow; services use these to gate edits. */
export function reviewCapabilities(principal: Principal): {
  canReview: boolean
  canApprove: boolean
} {
  return {
    canReview: hasPermission(principal, Permission.CandidateReview),
    canApprove: hasPermission(principal, Permission.CandidateApprove)
  }
}

export function hasAnyPermission(
  principal: Principal,
  permissionCodes: string[]
): boolean {
  return permissionCodes.some((code) => hasPermission(principal, code))
}

/** Stewards and approvers both see review work (queues, review rows in the catalogue). */
export function canSeeReviewWork(principal: Principal): boolean {
  return hasAnyPermission(principal, [
    Permission.CandidateReview,
    Permission.CandidateApprove
  ])
}
