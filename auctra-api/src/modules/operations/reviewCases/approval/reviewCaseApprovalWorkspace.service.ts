import { findSentBackComparisonSubjects } from './sentBackComparison'
import type { FastifyInstance } from 'fastify'
import type { ReviewCaseApprovalWorkspaceOut } from '../../../../interfaces/reviewCaseApprovalWorkspace.interface'
import { findReviewCaseSubjectsForCycle } from '../../../../dao/reviewCaseSubject.dao'
import { findActiveGroupsForUser } from '../../../../dao/userGroupMember.dao'
import { findReviewCaseApprovalVersion } from '../../../../dao/reviewCase.dao'
import { ConflictError } from '../../../../http/errors'
import { getReviewCaseDetail } from '../reviewCaseDetail.service'
import { buildApprovalWorkspace } from './approvalWorkspace'
import { findReviewCaseApprovalStepsForCycle } from '../../../../dao/reviewCaseApprovalStep.dao'
import {
  findApprovalSignoffs,
  findRetainedApprovals
} from '../../../../dao/approvalSignoff.dao'
import { retainedSubjectEvidence } from './retainedSubjectEvidence'
import { currentPairStepIds } from './pairApprovalEvidence'

export async function getReviewCaseApprovalWorkspace(
  fastify: FastifyInstance,
  reviewCaseId: string,
  actor: {
    userId: string
    canReview: boolean
    canApprove: boolean
    isSuperAdmin: boolean
  }
): Promise<ReviewCaseApprovalWorkspaceOut> {
  const detail = await getReviewCaseDetail(fastify, reviewCaseId)
  const [subjects, memberships, steps, retainedEvidence] = await Promise.all([
    findReviewCaseSubjectsForCycle(
      fastify.prisma,
      reviewCaseId,
      detail.approval.cycle
    ),
    findActiveGroupsForUser(fastify.prisma, actor.userId),
    findReviewCaseApprovalStepsForCycle(
      fastify.prisma,
      reviewCaseId,
      detail.approval.cycle
    ),
    findRetainedApprovals(fastify.prisma, reviewCaseId)
  ])
  const evidence = await findApprovalSignoffs(
    fastify.prisma,
    steps.map((step) => step.id)
  )
  const retained = retainedSubjectEvidence(subjects, retainedEvidence)
  const current = await findReviewCaseApprovalVersion(
    fastify.prisma,
    reviewCaseId
  )
  if (
    !current ||
    current.version !== detail.reviewCase.version ||
    current.approvalCycle !== detail.approval.cycle
  ) {
    throw new ConflictError(
      'Review case changed while loading the approval workspace',
      'VERSION_CONFLICT'
    )
  }
  return buildApprovalWorkspace(
    detail,
    subjects,
    {
      ...actor,
      groupIds: memberships.map((membership) => membership.groupId)
    },
    currentPairStepIds(steps, subjects, evidence),
    retained.map((item) => item.subject.id),
    // Only a resubmitted round needs the earlier version to compare against.
    detail.approval.resubmission
      ? await findSentBackComparisonSubjects(
          fastify.prisma,
          reviewCaseId,
          detail.approval.cycle
        )
      : []
  )
}
