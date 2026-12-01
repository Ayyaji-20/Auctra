import { reviewActivityPage } from './reviewCaseActivity.service'
import type { FastifyInstance } from 'fastify'
import type {
  ReviewCaseApprovalFeedbackOut,
  ReviewCaseApprovalStepOut,
  ReviewCaseDetailOut
} from '../../../interfaces/reviewCase.interface'
import { mapValidationErrors } from '../../../lib/validationErrors'
import {
  assembleReviewCaseUnionState,
  buildReviewCaseContributionsOut,
  buildReviewCaseFieldDiffs,
  existingCatalogueFromContext
} from './reviewCaseViewModel.service'
import { loadReviewCaseOrThrow } from './reviewCaseQuery.service'
import { selectPrimaryCandidate } from './reviewCaseRules'
import { formatReviewReference } from '../../../lib/reviewReference'
import {
  approvalPreviewSource,
  buildApprovalDocumentPreviews
} from './approval/approvalDocuments'
import {
  approvalCycleIsInProgress,
  returnedSubjectKinds
} from './reviewCaseEditGuard'
import {
  effectiveData,
  normalizedBaseForCandidate
} from '../candidates/candidateEffectiveData'
import { findLatestAuditEvent } from '../../../dao/auditEvent.dao'
import { reviewSubjectsFromState } from '../../../schemas/reviewCaseApprovalState'
import {
  feedbackFromAuditEvent,
  feedbackItemsForCycle,
  resubmissionForCycle
} from './reviewCaseFeedback'
import { findReviewCaseDuplicates } from './reviewCaseDuplicate.service'

function mapApprovalStep(step: {
  id: string
  cycle: number
  level: number
  groupId: string
  group: { name: string }
  status: string
  decidedById: string | null
  decidedBy: { displayName: string | null } | null
  decidedAt: Date | null
  reasonNote: string | null
}): ReviewCaseApprovalStepOut {
  return {
    id: step.id,
    cycle: step.cycle,
    level: step.level,
    groupId: step.groupId,
    name: step.group.name,
    status: step.status,
    decidedById: step.decidedById,
    decidedByName: step.decidedBy?.displayName ?? null,
    decidedAt: step.decidedAt?.toISOString() ?? null,
    reasonNote: step.reasonNote
  }
}

function feedbackFromStep(
  step: ReviewCaseApprovalStepOut
): ReviewCaseApprovalFeedbackOut | null {
  if (!step.reasonNote && !step.decidedByName && !step.decidedById) {
    return null
  }
  if (step.status === 'REJECTED') {
    return {
      kind: 'REJECTED',
      reasonNote: step.reasonNote,
      decidedByName: step.decidedByName,
      decidedAt: step.decidedAt,
      cycle: step.cycle,
      groupName: step.name
    }
  }
  if (step.status === 'CANCELLED' && (step.reasonNote || step.decidedById)) {
    return {
      kind: 'REQUEST_CHANGES',
      reasonNote: step.reasonNote,
      decidedByName: step.decidedByName,
      decidedAt: step.decidedAt,
      cycle: step.cycle,
      groupName: step.name
    }
  }
  return null
}

function feedbackFromCurrentCycle(
  items: ReviewCaseApprovalStepOut[],
  cycle: number
): ReviewCaseApprovalFeedbackOut | null {
  const current = items.filter((step) => step.cycle === cycle)
  const rejected = current.find((step) => step.status === 'REJECTED')
  if (rejected) {
    return feedbackFromStep(rejected)
  }
  const sentBack = current.find(
    (step) =>
      step.status === 'CANCELLED' && (step.reasonNote || step.decidedById)
  )
  return sentBack ? feedbackFromStep(sentBack) : null
}

async function feedbackFromAudit(
  fastify: FastifyInstance,
  reviewCaseId: string,
  cycle: number,
  options: { currentOverrideOnly?: boolean } = {}
): Promise<ReviewCaseApprovalFeedbackOut | null> {
  const audit = await findLatestAuditEvent(fastify.prisma, {
    targetType: 'review_case',
    targetId: reviewCaseId,
    action: {
      in: options.currentOverrideOnly
        ? [
            'REVIEW_CASE_SENT_BACK',
            'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
            'REVIEW_CASE_SUBJECT_REJECTED'
          ]
        : [
            'REVIEW_CASE_CHANGES_REQUESTED',
            'REVIEW_CASE_REJECTED',
            'REVIEW_CASE_SENT_BACK',
            'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
            'REVIEW_CASE_SUBJECT_REJECTED'
          ]
    }
  })
  if (!audit) {
    return null
  }
  const scoped =
    audit.action === 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED' ||
    audit.action === 'REVIEW_CASE_SUBJECT_REJECTED'
  if (
    options.currentOverrideOnly &&
    audit.action !== 'REVIEW_CASE_SENT_BACK' &&
    !scoped
  ) {
    return null
  }
  const feedback = await feedbackFromAuditEvent(fastify, audit, cycle)
  if (options.currentOverrideOnly && feedback.cycle !== cycle) {
    return null
  }
  return feedback
}

export async function getReviewCaseDetail(
  fastify: FastifyInstance,
  reviewCaseId: string
): Promise<ReviewCaseDetailOut> {
  const reviewCase = await loadReviewCaseOrThrow(fastify, reviewCaseId)
  const { fieldSelections, union, mergedDraft, catalogueContext } =
    await assembleReviewCaseUnionState(fastify.prisma, reviewCase)

  const validationErrors = reviewCase.candidates.flatMap((candidate) =>
    mapValidationErrors(candidate.validationErrors)
  )

  const primary =
    reviewCase.candidates.length > 0
      ? selectPrimaryCandidate(reviewCase.candidates)
      : null
  const primaryEffective = primary
    ? effectiveData(
        normalizedBaseForCandidate(primary.rawData, primary.normalizedData),
        primary.correctedData
      )
    : mergedDraft
  const effectiveProperty =
    primaryEffective.property ?? mergedDraft.property ?? null

  const { fieldDiff, proposedCatalogueDiff } = buildReviewCaseFieldDiffs(
    reviewCase,
    { catalogueContext, mergedDraft }
  )

  const { possibleMatches, hasPossibleDuplicate } =
    await findReviewCaseDuplicates(
      fastify.prisma,
      reviewCase,
      effectiveProperty
    )

  const documents = primary
    ? await buildApprovalDocumentPreviews(
        approvalPreviewSource(primary.normalizedData, primary.rawData),
        { db: fastify.prisma, recordKey: primary.recordKey }
      )
    : []

  const [propertyActivity, auctionActivity] = await Promise.all([
    reviewActivityPage(fastify, reviewCase, 'PROPERTY'),
    reviewActivityPage(fastify, reviewCase, 'AUCTION')
  ])
  const items = reviewCase.approvalSteps.map(mapApprovalStep)
  const feedback =
    (await feedbackFromAudit(fastify, reviewCase.id, reviewCase.approvalCycle, {
      currentOverrideOnly: true
    })) ??
    feedbackFromCurrentCycle(items, reviewCase.approvalCycle) ??
    (await feedbackFromAudit(fastify, reviewCase.id, reviewCase.approvalCycle))
  const approvalInProgress = approvalCycleIsInProgress(reviewCase)
  const returnedSubjects = returnedSubjectKinds(
    reviewCase,
    reviewSubjectsFromState(reviewCase.approvalState, reviewCase.id)
  )
  const scopedFeedback = await feedbackItemsForCycle(
    fastify,
    reviewCase.id,
    reviewCase.approvalCycle
  )
  const feedbackItems =
    scopedFeedback.length > 0 ? scopedFeedback : feedback ? [feedback] : []
  const resubmission = approvalInProgress
    ? await resubmissionForCycle(
        fastify,
        reviewCase.id,
        reviewCase.approvalCycle
      )
    : null

  return {
    reviewCase: {
      id: reviewCase.id,
      reviewReference: formatReviewReference(reviewCase.referenceNumber),
      reviewSubjectKey: reviewCase.reviewSubjectKey,
      caseType: reviewCase.caseType,
      status: reviewCase.status,
      catalogueActionIntent: reviewCase.catalogueActionIntent,
      canonicalPropertyId: reviewCase.canonicalPropertyId,
      recrawlReset: reviewCase.recrawlReset,
      awaitingPublish: reviewCase.awaitingPublishAt !== null,
      version: reviewCase.version,
      openedAt: reviewCase.openedAt.toISOString(),
      closedAt: reviewCase.closedAt?.toISOString() ?? null,
      fieldSelections: fieldSelections as Record<string, unknown>,
      hasPossibleDuplicate
    },
    contributions: buildReviewCaseContributionsOut(reviewCase),
    existingCatalogue: existingCatalogueFromContext(catalogueContext),
    fieldDiff,
    proposedCatalogueDiff,
    mergedDraft,
    conflicts: union.conflicts,
    union,
    validationErrors,
    possibleMatches,
    documents,
    approval: {
      cycle: reviewCase.approvalCycle,
      submittedForApprovalAt:
        reviewCase.submittedForApprovalAt?.toISOString() ?? null,
      approvalInProgress,
      items,
      feedback,
      feedbackItems,
      returnedSubjects,
      resubmission,
      activity: { property: propertyActivity, auction: auctionActivity }
    }
  }
}
