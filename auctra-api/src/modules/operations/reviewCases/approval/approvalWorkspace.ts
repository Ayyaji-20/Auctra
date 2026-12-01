import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import type { ReviewCaseDetailOut } from '../../../../interfaces/reviewCase.interface'
import type {
  ReviewCaseApprovalWorkspaceOut,
  ReviewWorkspaceBlocker,
  ReviewWorkspacePreviousSubjectOut,
  ReviewWorkspaceSubjectOut
} from '../../../../interfaces/reviewCaseApprovalWorkspace.interface'
import type { ApprovalDocumentPreviewOut } from '../../../../schemas/approvalDocuments'
import type { EffectiveRecord } from '../../../../schemas/effectiveRecord'
import { canonicalRequestHash } from '../../../../shared/canonicalHash'
import { ingestionRecordSchema } from '../../../ingestion/contracts/v1/record'
import { collectMaterializationIssues } from '../../../catalogue/catalogueCompleteness'
import { hasUnresolvedUnionConflicts } from '../candidateUnion'
import { selectPrimaryCandidate } from '../reviewCaseRules'
import { groupApprovalWorkspaceDocuments } from './approvalWorkspaceDocuments'
import { eligibleApprovalGroupIds } from './approvalActor'
import { stepsForCurrentPair } from './pairApprovalEvidence'
import { terminalReviewContent } from './terminalReviewContent'

export type ApprovalWorkspaceActor = {
  canReview: boolean
  canApprove: boolean
  isSuperAdmin: boolean
  groupIds: string[]
}

export function reviewSubjectSnapshot(
  data: EffectiveRecord['property'] | EffectiveRecord['auction'],
  documents: Pick<ApprovalDocumentPreviewOut, 'checksumSha256'>[]
) {
  return {
    data: JSON.parse(JSON.stringify(data ?? null)) as Prisma.JsonValue,
    documentChecksums: [
      ...new Set(documents.map((document) => document.checksumSha256))
    ].sort()
  }
}

function subjectOut(
  kind: ReviewCaseSubject['kind'],
  subject: ReviewCaseSubject | undefined,
  snapshot: ReturnType<typeof reviewSubjectSnapshot>,
  retainedIds: string[]
): ReviewWorkspaceSubjectOut {
  return {
    kind,
    id: subject?.id ?? null,
    subjectKey: subject?.subjectKey ?? null,
    status: subject?.status ?? 'UNKNOWN',
    revision: subject?.revision ?? null,
    contentHash: subject?.contentHash ?? null,
    snapshotData: subject?.snapshotData ?? null,
    approvalRetained: Boolean(subject && retainedIds.includes(subject.id)),
    matchesCurrentDraft: subject
      ? canonicalRequestHash(subject.snapshotData) === subject.contentHash &&
        canonicalRequestHash(snapshot) === subject.contentHash
      : null
  }
}

function previousSubjectOut(
  subjects: ReviewCaseSubject[],
  kind: ReviewCaseSubject['kind']
): ReviewWorkspacePreviousSubjectOut | null {
  const subject = subjects.find((item) => item.kind === kind)
  return subject
    ? {
        kind,
        cycle: subject.cycle,
        status: subject.status,
        snapshotData: subject.snapshotData
      }
    : null
}

function action(blockers: ReviewWorkspaceBlocker[]) {
  const unique = [...new Set(blockers)]
  return { eligible: unique.length === 0, blockers: unique }
}

function primaryQueuedStatus(detail: ReviewCaseDetailOut) {
  const queued = detail.contributions.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )
  if (!queued.length) return null
  return selectPrimaryCandidate(
    queued.map((candidate) => ({
      id: candidate.candidateId,
      observedAt: new Date(candidate.observedAt),
      queueDisposition: 'QUEUE' as const,
      status: candidate.status
    }))
  ).status
}

function reviewDataIssues(detail: ReviewCaseDetailOut) {
  const parsed = ingestionRecordSchema
    .pick({ property: true, auction: true })
    .safeParse(detail.mergedDraft)
  if (!parsed.success) {
    return parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message
    }))
  }
  const issues = collectMaterializationIssues(parsed.data)
  const queued = detail.contributions.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )
  if (queued.length) {
    const primary = selectPrimaryCandidate(
      queued.map((candidate) => ({
        id: candidate.candidateId,
        observedAt: new Date(candidate.observedAt),
        queueDisposition: 'QUEUE' as const
      }))
    )
    if (
      queued.some(
        (candidate) =>
          candidate.candidateId !== primary.id && candidate.effective.auction
      )
    )
      issues.push({
        path: 'auction',
        message:
          'Additional auction observations must be separated before approving this pair'
      })
  }
  return issues
}

function eligibleGroupIds(
  detail: ReviewCaseDetailOut,
  actor: ApprovalWorkspaceActor,
  verifiedStepIds: string[]
) {
  if (
    !actor.canApprove ||
    detail.reviewCase.status !== 'OPEN' ||
    detail.reviewCase.awaitingPublish
  )
    return []
  const current = detail.approval.items.filter(
    (step) => step.cycle === detail.approval.cycle
  )
  return eligibleApprovalGroupIds(
    stepsForCurrentPair(current, verifiedStepIds),
    actor
  )
}

function decisionBlockers(
  detail: ReviewCaseDetailOut,
  actor: ApprovalWorkspaceActor,
  groups: string[]
): ReviewWorkspaceBlocker[] {
  const blockers: ReviewWorkspaceBlocker[] = []
  if (detail.reviewCase.status !== 'OPEN') blockers.push('CASE_NOT_OPEN')
  if (detail.reviewCase.awaitingPublish) blockers.push('AWAITING_PUBLICATION')
  if (!actor.canApprove) blockers.push('NO_APPROVE_PERMISSION')
  if (!detail.approval.approvalInProgress) blockers.push('NOT_SUBMITTED')
  if (!groups.length) blockers.push('NO_ELIGIBLE_APPROVAL_STEP')
  if (primaryQueuedStatus(detail) !== 'PENDING_APPROVAL') {
    blockers.push('NO_QUEUED_CANDIDATE')
  }
  return blockers
}

/**
 * A request-changes decision ends the approval round. The other subject can
 * still be decided without a live approval step while the round stays returned.
 */
function returnedRoundBlockers(
  detail: ReviewCaseDetailOut,
  actor: ApprovalWorkspaceActor,
  cycleGroupIds: string[]
): ReviewWorkspaceBlocker[] {
  const blockers: ReviewWorkspaceBlocker[] = []
  if (detail.reviewCase.status !== 'OPEN') blockers.push('CASE_NOT_OPEN')
  if (detail.reviewCase.awaitingPublish) blockers.push('AWAITING_PUBLICATION')
  if (!actor.canApprove) blockers.push('NO_APPROVE_PERMISSION')
  else if (
    !actor.isSuperAdmin &&
    !actor.groupIds.some((groupId) => cycleGroupIds.includes(groupId))
  )
    blockers.push('NO_ELIGIBLE_APPROVAL_STEP')
  if (primaryQueuedStatus(detail) !== 'DRAFT') {
    blockers.push('NO_QUEUED_CANDIDATE')
  }
  return blockers
}

function subjectBlockers(
  subject: ReviewWorkspaceSubjectOut,
  present: boolean,
  missingCode: 'MISSING_PROPERTY' | 'MISSING_AUCTION'
): ReviewWorkspaceBlocker[] {
  if (!present) return [missingCode]
  if (!subject.id) return ['SUBJECTS_NOT_INITIALIZED']
  const blockers: ReviewWorkspaceBlocker[] = []
  if (subject.status !== 'PENDING' && !subject.approvalRetained)
    blockers.push('SUBJECT_NOT_PENDING')
  if (!subject.matchesCurrentDraft) blockers.push('SUBJECT_CONTENT_CHANGED')
  return blockers
}

function editSubjectBlockers(
  subject: ReviewWorkspaceSubjectOut,
  allowReturned: boolean
): ReviewWorkspaceBlocker[] {
  if (
    !subject.id ||
    subject.approvalRetained ||
    subject.status === 'PENDING' ||
    (allowReturned && subject.status === 'CHANGES_REQUESTED')
  )
    return []
  return ['SUBJECT_NOT_PENDING']
}

/** Same rule as returnedSubjectKinds, on the workspace's current-cycle subjects. */
function isReturnedRound(
  detail: ReviewCaseDetailOut,
  property: ReviewWorkspaceSubjectOut,
  auction: ReviewWorkspaceSubjectOut
) {
  return (
    !detail.approval.approvalInProgress &&
    [property, auction].some(
      (subject) => subject.status === 'CHANGES_REQUESTED'
    )
  )
}

function editActions(
  detail: ReviewCaseDetailOut,
  actor: ApprovalWorkspaceActor,
  base: ReviewWorkspaceBlocker[],
  property: ReviewWorkspaceSubjectOut,
  auction: ReviewWorkspaceSubjectOut
) {
  const blockers = detail.approval.approvalInProgress ? [...base] : []
  const allowReturned = !detail.approval.approvalInProgress && actor.canReview
  const returnedRound = isReturnedRound(detail, property, auction)
  if (!detail.approval.approvalInProgress && !actor.canReview)
    blockers.push('NO_EDIT_PERMISSION')
  if (detail.reviewCase.status !== 'OPEN') blockers.push('CASE_NOT_OPEN')
  if (detail.reviewCase.awaitingPublish) blockers.push('AWAITING_PUBLICATION')
  if (
    !['DRAFT', 'PENDING_APPROVAL'].includes(primaryQueuedStatus(detail) ?? '')
  )
    blockers.push('NO_QUEUED_CANDIDATE')
  const forSubject = (subject: ReviewWorkspaceSubjectOut) => {
    const subjectBase =
      returnedRound && subject.status !== 'CHANGES_REQUESTED'
        ? returnedRoundBlockers(
            detail,
            actor,
            detail.approval.items
              .filter((step) => step.cycle === detail.approval.cycle)
              .map((step) => step.groupId)
          )
        : blockers
    return action([
      ...subjectBase,
      ...editSubjectBlockers(subject, allowReturned)
    ])
  }
  return {
    edit: action(blockers),
    editProperty: forSubject(property),
    editAuction: forSubject(auction)
  }
}

function workspaceSubjects(
  detail: ReviewCaseDetailOut,
  subjects: ReviewCaseSubject[],
  retainedIds: string[]
) {
  const currentSubjects = subjects.filter(
    (subject) =>
      subject.cycle === detail.approval.cycle &&
      subject.reviewCaseId === detail.reviewCase.id
  )
  const documents = groupApprovalWorkspaceDocuments(
    detail.documents,
    detail.mergedDraft.auction?.sourceAuctionId
  )
  return {
    property: subjectOut(
      'PROPERTY',
      currentSubjects.find((subject) => subject.kind === 'PROPERTY'),
      reviewSubjectSnapshot(detail.mergedDraft.property, [
        ...documents.property,
        ...documents.unassigned
      ]),
      retainedIds
    ),
    auction: subjectOut(
      'AUCTION',
      currentSubjects.find((subject) => subject.kind === 'AUCTION'),
      reviewSubjectSnapshot(detail.mergedDraft.auction, documents.auction),
      retainedIds
    )
  }
}

function decisionActions(
  detail: ReviewCaseDetailOut,
  actor: ApprovalWorkspaceActor,
  groups: string[],
  property: ReviewWorkspaceSubjectOut,
  auction: ReviewWorkspaceSubjectOut,
  dataIssues: ReturnType<typeof reviewDataIssues>
) {
  const base = decisionBlockers(detail, actor, groups)
  const returnedRound = isReturnedRound(detail, property, auction)
  const decisionBase = returnedRound
    ? returnedRoundBlockers(
        detail,
        actor,
        detail.approval.items
          .filter((step) => step.cycle === detail.approval.cycle)
          .map((step) => step.groupId)
      )
    : base
  const propertyBlockers = subjectBlockers(
    property,
    Boolean(detail.mergedDraft.property),
    'MISSING_PROPERTY'
  )
  const auctionBlockers = subjectBlockers(
    auction,
    Boolean(detail.mergedDraft.auction),
    'MISSING_AUCTION'
  )
  const pairBlockers = [...base, ...propertyBlockers, ...auctionBlockers]
  if (hasUnresolvedUnionConflicts(detail.conflicts))
    pairBlockers.push('UNRESOLVED_CONFLICTS')
  if (dataIssues.length) pairBlockers.push('INVALID_REVIEW_DATA')
  return {
    ...editActions(detail, actor, base, property, auction),
    approvePair: action(pairBlockers),
    requestPropertyChanges: action([...decisionBase, ...propertyBlockers]),
    // Rejecting from either step rejects the whole pair, so each reject
    // action is gated by its own subject only (the sibling may be returned).
    rejectPropertyAndAuction: action([
      ...decisionBase,
      ...propertyBlockers,
      ...(returnedRound ? [] : auctionBlockers)
    ]),
    requestAuctionChanges: action([...decisionBase, ...auctionBlockers]),
    rejectAuction: action([
      ...decisionBase,
      ...auctionBlockers,
      ...(returnedRound ? [] : propertyBlockers)
    ])
  }
}

function approvalPrerequisitesMet(
  detail: ReviewCaseDetailOut,
  property: ReviewWorkspaceSubjectOut,
  auction: ReviewWorkspaceSubjectOut,
  current: ReviewCaseDetailOut['approval']['items'],
  verifiedStepIds: string[],
  dataIssues: ReturnType<typeof reviewDataIssues>
) {
  return (
    (detail.reviewCase.status === 'APPROVED' ||
      (detail.reviewCase.status === 'OPEN' &&
        detail.reviewCase.awaitingPublish)) &&
    property.status === 'APPROVED' &&
    auction.status === 'APPROVED' &&
    property.matchesCurrentDraft === true &&
    auction.matchesCurrentDraft === true &&
    current.length > 0 &&
    current.every(
      (step) => step.status === 'APPROVED' && verifiedStepIds.includes(step.id)
    ) &&
    dataIssues.length === 0 &&
    !hasUnresolvedUnionConflicts(detail.conflicts)
  )
}

export function buildApprovalWorkspace(
  detail: ReviewCaseDetailOut,
  subjects: ReviewCaseSubject[],
  actor: ApprovalWorkspaceActor,
  verifiedStepIds: string[] = [],
  retainedIds: string[] = [],
  previousSubjects: ReviewCaseSubject[] = []
): ReviewCaseApprovalWorkspaceOut {
  detail = terminalReviewContent(detail, subjects)
  const cycle = detail.approval.cycle
  const { property, auction } = workspaceSubjects(detail, subjects, retainedIds)
  const current = detail.approval.items.filter((step) => step.cycle === cycle)
  const groups = eligibleGroupIds(detail, actor, verifiedStepIds)
  const dataIssues = reviewDataIssues(detail)
  const prerequisitesMet = approvalPrerequisitesMet(
    detail,
    property,
    auction,
    current,
    verifiedStepIds,
    dataIssues
  )
  return {
    ...detail,
    workspace: {
      caseVersion: detail.reviewCase.version,
      cycle,
      candidateVersions: detail.contributions
        .filter((candidate) => candidate.queueDisposition === 'QUEUE')
        .map((candidate) => ({
          candidateId: candidate.candidateId,
          version: candidate.version
        })),
      subjects: { property, auction },
      previousSubjects: {
        property: previousSubjectOut(previousSubjects, 'PROPERTY'),
        auction: previousSubjectOut(previousSubjects, 'AUCTION')
      },
      // Display shared documents in both cards without changing saved snapshots.
      documents: groupApprovalWorkspaceDocuments(
        detail.documents,
        detail.mergedDraft.auction?.sourceAuctionId,
        { includeSharedInAuction: true }
      ),
      signoffs: {
        current: current.map((step) => ({
          ...step,
          matchesCurrentSubjects: verifiedStepIds.includes(step.id)
        })),
        completed: current.filter(
          (step) =>
            step.status === 'APPROVED' && verifiedStepIds.includes(step.id)
        ).length,
        total: current.length,
        eligibleGroupIds: groups
      },
      actions: decisionActions(
        detail,
        actor,
        groups,
        property,
        auction,
        dataIssues
      ),
      publication: {
        approvalPrerequisitesMet: prerequisitesMet,
        blockers: prerequisitesMet
          ? ['PUBLICATION_CHECK_REQUIRED']
          : ['APPROVALS_INCOMPLETE']
      },
      dataIssues
    }
  }
}
