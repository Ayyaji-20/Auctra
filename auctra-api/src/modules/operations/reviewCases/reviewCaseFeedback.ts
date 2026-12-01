import type { FastifyInstance } from 'fastify'
import type {
  ReviewCaseApprovalFeedbackOut,
  ReviewCaseResubmissionOut
} from '../../../interfaces/reviewCase.interface'
import type { AuditAction } from '../../../interfaces/audit.interface'
import { isPlainObject } from '../../../shared/objects'
import { findRecentAuditEvents } from '../../../dao/auditEvent.dao'
import { findUserById } from '../../../dao/user.dao'
import { findUserGroupsByIds } from '../../../dao/userGroup.dao'
import { SUPER_ADMIN_GROUP_NAME } from '../../access/superAdmin'

type AuditRow = Awaited<ReturnType<typeof findRecentAuditEvents>>[number]
type SubjectKind = 'PROPERTY' | 'AUCTION'

const SUBJECT_DECISION_ACTIONS: AuditAction[] = [
  'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
  'REVIEW_CASE_SUBJECT_REJECTED'
]

function isSubjectDecision(action: string) {
  return (SUBJECT_DECISION_ACTIONS as string[]).includes(action)
}

function afterDataOf(audit: AuditRow) {
  return isPlainObject(audit.afterData) ? audit.afterData : null
}

/**
 * Group the decision is attributed to, as recorded when it was made. A Super Admin
 * acts for every group, so the card names Super Admin rather than one approval group.
 */
async function decisionGroupName(
  fastify: FastifyInstance,
  afterData: Record<string, unknown> | null
): Promise<string | null> {
  if (afterData?.decidedAsSuperAdmin === true) return SUPER_ADMIN_GROUP_NAME
  if (typeof afterData?.groupId === 'string') {
    const [group] = await findUserGroupsByIds(fastify.prisma, [
      afterData.groupId
    ])
    if (group) return group.name
  }
  return typeof afterData?.groupCode === 'string' ? afterData.groupCode : null
}

/** Maps one decision audit event to the feedback shown to approvers and stewards. */
export async function feedbackFromAuditEvent(
  fastify: FastifyInstance,
  audit: AuditRow,
  fallbackCycle: number
): Promise<ReviewCaseApprovalFeedbackOut> {
  const afterData = afterDataOf(audit)
  const scoped = isSubjectDecision(audit.action)
  const decidedByName = audit.actorUserId
    ? ((await findUserById(fastify.prisma, audit.actorUserId))?.displayName ??
      null)
    : null
  return {
    kind:
      audit.action === 'REVIEW_CASE_REJECTED' ||
      audit.action === 'REVIEW_CASE_SUBJECT_REJECTED'
        ? 'REJECTED'
        : 'REQUEST_CHANGES',
    reasonNote: audit.reasonNote,
    decidedByName,
    decidedAt: audit.createdAt.toISOString(),
    cycle:
      afterData && typeof afterData.cycle === 'number'
        ? afterData.cycle
        : fallbackCycle,
    groupName: await decisionGroupName(fastify, afterData),
    ...(scoped &&
    (afterData?.subjectKind === 'PROPERTY' ||
      afterData?.subjectKind === 'AUCTION')
      ? {
          subjectKind: afterData.subjectKind as SubjectKind,
          affectedSubjects: Array.isArray(afterData.affectedSubjects)
            ? afterData.affectedSubjects.filter(
                (kind): kind is SubjectKind =>
                  kind === 'PROPERTY' || kind === 'AUCTION'
              )
            : []
        }
      : {})
  }
}

/**
 * Latest subject decision per subject in one cycle, so a property that was sent
 * back earlier keeps its message after the auction is sent back too.
 */
export async function feedbackItemsForCycle(
  fastify: FastifyInstance,
  reviewCaseId: string,
  cycle: number
): Promise<ReviewCaseApprovalFeedbackOut[]> {
  if (cycle < 1) return []
  const events = await findRecentAuditEvents(fastify.prisma, {
    targetType: 'review_case',
    targetId: reviewCaseId,
    actions: SUBJECT_DECISION_ACTIONS,
    take: 40
  })
  const latest = new Map<SubjectKind, AuditRow>()
  for (const audit of events) {
    const afterData = afterDataOf(audit)
    const kind = afterData?.subjectKind
    if (kind !== 'PROPERTY' && kind !== 'AUCTION') continue
    if (afterData?.cycle !== cycle || latest.has(kind)) continue
    latest.set(kind, audit)
  }
  const items: ReviewCaseApprovalFeedbackOut[] = []
  for (const kind of ['PROPERTY', 'AUCTION'] as const) {
    const audit = latest.get(kind)
    if (audit) items.push(await feedbackFromAuditEvent(fastify, audit, cycle))
  }
  return items
}

/** The steward's resubmission note and the approvers' earlier requests, for round 2 onward. */
export async function resubmissionForCycle(
  fastify: FastifyInstance,
  reviewCaseId: string,
  cycle: number
): Promise<ReviewCaseResubmissionOut | null> {
  if (cycle < 2) return null
  const previousFeedback = await feedbackItemsForCycle(
    fastify,
    reviewCaseId,
    cycle - 1
  )
  const changesRequested = previousFeedback.filter(
    (item) => item.kind === 'REQUEST_CHANGES'
  )
  if (!changesRequested.length) return null
  const submissions = await findRecentAuditEvents(fastify.prisma, {
    targetType: 'review_case',
    targetId: reviewCaseId,
    actions: ['REVIEW_CASE_SUBMITTED_FOR_APPROVAL'],
    take: 5
  })
  const submitted = submissions.find(
    (audit) => afterDataOf(audit)?.cycle === cycle
  )
  if (!submitted) return null
  const submittedBy = submitted.actorUserId
    ? await findUserById(fastify.prisma, submitted.actorUserId)
    : null
  return {
    cycle,
    submittedAt: submitted.createdAt.toISOString(),
    submittedByName: submittedBy?.displayName ?? null,
    reasonNote: submitted.reasonNote,
    previousFeedback: changesRequested
  }
}
