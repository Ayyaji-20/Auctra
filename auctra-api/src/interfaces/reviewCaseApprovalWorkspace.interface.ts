import type { ReviewCaseSubject } from './reviewCaseSubject.interface'

import type {
  ReviewCaseDetailOut,
  ReviewCaseApprovalStepOut
} from './reviewCase.interface'
import type { ApprovalDocumentPreviewOut } from '../schemas/approvalDocuments'

export type ReviewWorkspaceBlocker =
  | 'CASE_NOT_OPEN'
  | 'AWAITING_PUBLICATION'
  | 'NO_APPROVE_PERMISSION'
  | 'NO_EDIT_PERMISSION'
  | 'NO_ELIGIBLE_APPROVAL_STEP'
  | 'NOT_SUBMITTED'
  | 'NO_QUEUED_CANDIDATE'
  | 'SUBJECTS_NOT_INITIALIZED'
  | 'SUBJECT_NOT_PENDING'
  | 'SUBJECT_NOT_RETURNED'
  | 'SUBJECT_CONTENT_CHANGED'
  | 'MISSING_PROPERTY'
  | 'MISSING_AUCTION'
  | 'UNRESOLVED_CONFLICTS'
  | 'INVALID_REVIEW_DATA'
  | 'APPROVALS_INCOMPLETE'
  | 'PUBLICATION_CHECK_REQUIRED'

export type ReviewWorkspaceSubjectOut = {
  kind: ReviewCaseSubject['kind']
  id: string | null
  subjectKey: string | null
  status: ReviewCaseSubject['status'] | 'UNKNOWN'
  revision: number | null
  contentHash: string | null
  snapshotData: ReviewCaseSubject['snapshotData'] | null
  matchesCurrentDraft: boolean | null
  approvalRetained: boolean
}

/** The version of a subject from an earlier round, for before/after comparison. */
export type ReviewWorkspacePreviousSubjectOut = {
  kind: ReviewCaseSubject['kind']
  cycle: number
  status: ReviewCaseSubject['status']
  snapshotData: ReviewCaseSubject['snapshotData']
}

export type ReviewWorkspaceActionOut = {
  eligible: boolean
  blockers: ReviewWorkspaceBlocker[]
}

export type ReviewCaseApprovalWorkspaceOut = ReviewCaseDetailOut & {
  workspace: {
    caseVersion: number
    cycle: number
    candidateVersions: Array<{ candidateId: string; version: number }>
    subjects: {
      property: ReviewWorkspaceSubjectOut
      auction: ReviewWorkspaceSubjectOut
    }
    /** Earlier-round versions, so approvers can see what changed after a send back. */
    previousSubjects: {
      property: ReviewWorkspacePreviousSubjectOut | null
      auction: ReviewWorkspacePreviousSubjectOut | null
    }
    documents: {
      property: ApprovalDocumentPreviewOut[]
      auction: ApprovalDocumentPreviewOut[]
      unassigned: ApprovalDocumentPreviewOut[]
    }
    signoffs: {
      current: Array<
        ReviewCaseApprovalStepOut & { matchesCurrentSubjects: boolean }
      >
      completed: number
      total: number
      eligibleGroupIds: string[]
    }
    actions: {
      edit: ReviewWorkspaceActionOut
      editProperty: ReviewWorkspaceActionOut
      editAuction: ReviewWorkspaceActionOut
      approvePair: ReviewWorkspaceActionOut
      requestPropertyChanges: ReviewWorkspaceActionOut
      rejectPropertyAndAuction: ReviewWorkspaceActionOut
      requestAuctionChanges: ReviewWorkspaceActionOut
      rejectAuction: ReviewWorkspaceActionOut
    }
    publication: {
      approvalPrerequisitesMet: boolean
      blockers: ReviewWorkspaceBlocker[]
    }
    dataIssues: Array<{ path: string; message: string }>
  }
}
