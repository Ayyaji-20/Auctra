import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'
import type {
  AuditAction,
  AuditTargetType
} from '../interfaces/audit.interface'

export async function createAuditEvent(
  db: DbClient,
  data: Prisma.AuditEventUncheckedCreateInput
) {
  return db.auditEvent.create({ data })
}

export async function createAuditEvents(
  db: DbClient,
  data: Prisma.AuditEventCreateManyInput[]
) {
  return db.auditEvent.createMany({ data })
}

export async function findAuditEventsByTargets(
  db: DbClient,
  input: {
    targetType: AuditTargetType
    targetIds: string[]
    action: AuditAction
  }
) {
  if (!input.targetIds.length) return []
  return db.auditEvent.findMany({
    where: {
      targetType: input.targetType,
      targetId: { in: input.targetIds },
      action: input.action
    },
    select: { targetId: true, afterData: true }
  })
}

/** Newest events for one target, limited to the given actions. */
export function findRecentAuditEvents(
  db: DbClient,
  input: {
    targetType: AuditTargetType
    targetId: string
    actions: AuditAction[]
    take: number
  }
) {
  return db.auditEvent.findMany({
    where: {
      targetType: input.targetType,
      targetId: input.targetId,
      action: { in: input.actions }
    },
    orderBy: { createdAt: 'desc' },
    take: input.take
  })
}

export async function findLatestAuditEvent(
  db: DbClient,
  input: {
    targetType: AuditTargetType
    targetId: string | { in: string[] }
    action: AuditAction | { in: AuditAction[] }
  }
) {
  return db.auditEvent.findFirst({
    where: {
      targetType: input.targetType,
      targetId: input.targetId,
      action: input.action
    },
    orderBy: { createdAt: 'desc' }
  })
}
export function findSubjectComparisonAuditEvents(
  db: DbClient,
  reviewCaseId: string,
  cycle: number,
  subjectIds: string[]
) {
  return db.auditEvent.findMany({
    where: {
      targetType: 'review_case',
      targetId: reviewCaseId,
      OR: [
        {
          action: 'REVIEW_CASE_SUBJECT_CHANGES_REQUESTED',
          afterData: { path: ['cycle'], equals: cycle }
        },
        {
          action: 'REVIEW_CASE_DRAFT_UPDATED',
          OR: subjectIds.map((id) => ({
            beforeData: { path: ['subjectId'], equals: id }
          }))
        }
      ]
    },
    select: {
      action: true,
      beforeData: true,
      afterData: true,
      createdAt: true
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })
}
