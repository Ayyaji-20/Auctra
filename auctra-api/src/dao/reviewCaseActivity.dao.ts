import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export function findReviewActivity(
  db: DbClient,
  where: Prisma.AuditEventWhereInput,
  take: number
) {
  return db.auditEvent.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: {
      id: true,
      action: true,
      targetId: true,
      beforeData: true,
      afterData: true,
      createdAt: true,
      reasonNote: true,
      actorUser: { select: { displayName: true } }
    }
  })
}

export function countReviewActivity(
  db: DbClient,
  where: Prisma.AuditEventWhereInput
) {
  return db.auditEvent.count({ where })
}
