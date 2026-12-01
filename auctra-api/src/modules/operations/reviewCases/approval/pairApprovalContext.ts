import type { ReviewCaseSubject } from '../../../../interfaces/reviewCaseSubject.interface'
import type { Prisma } from '@prisma/client'
import { ForbiddenError } from '../../../../http/errors'
import { findReviewCaseApprovalStepsForCycle } from '../../../../dao/reviewCaseApprovalStep.dao'
import { findApprovalSignoffs } from '../../../../dao/approvalSignoff.dao'
import { findActiveGroupsForUser } from '../../../../dao/userGroupMember.dao'
import { eligibleApprovalGroupIds } from './approvalActor'
import { currentPairStepIds, stepsForCurrentPair } from './pairApprovalEvidence'
import { resolveActorPendingStep } from './approvalSteps.service'

export async function resolvePairActorStep(
  tx: Prisma.TransactionClient,
  subjects: ReviewCaseSubject[],
  input: {
    reviewCaseId: string
    cycle: number
    groupId?: string
    actor: { userId: string; canApprove: boolean; isSuperAdmin: boolean }
  }
) {
  if (!input.actor.canApprove)
    throw new ForbiddenError('Insufficient permissions', 'FORBIDDEN')
  const steps = await findReviewCaseApprovalStepsForCycle(
    tx,
    input.reviewCaseId,
    input.cycle
  )
  const evidence = await findApprovalSignoffs(
    tx,
    steps.map((item) => item.id)
  )
  const effectiveSteps = stepsForCurrentPair(
    steps,
    currentPairStepIds(steps, subjects, evidence)
  )
  const memberships = await findActiveGroupsForUser(tx, input.actor.userId)
  const groupIds = memberships.map((item) => item.groupId)
  const eligible = eligibleApprovalGroupIds(effectiveSteps, {
    groupIds,
    isSuperAdmin: input.actor.isSuperAdmin
  })
  if (!eligible.length || (input.groupId && !eligible.includes(input.groupId)))
    throw new ForbiddenError(
      'No eligible approval step for this actor',
      'REVIEW_CASE_APPROVAL_STEP_FORBIDDEN'
    )
  const fullyReviewed =
    effectiveSteps.length > 0 &&
    effectiveSteps.every((item) => item.status === 'APPROVED')
  const step = resolveActorPendingStep(
    effectiveSteps
      .filter((item) => eligible.includes(item.groupId))
      .map((item) =>
        fullyReviewed ? { ...item, status: 'PENDING' as const } : item
      ),
    groupIds,
    input.groupId,
    input.actor.isSuperAdmin
  )
  return { steps, effectiveSteps, step, fullyReviewed }
}
