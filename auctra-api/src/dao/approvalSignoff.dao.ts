import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export function findApprovalSignoffs(db: DbClient, stepIds: string[]) {
  return db.approvalSignoff.findMany({
    where: { stepId: { in: stepIds } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })
}

export function createApprovalSignoffs(
  db: DbClient,
  data: Prisma.ApprovalSignoffCreateManyInput[]
) {
  return db.approvalSignoff.createMany({ data })
}

export function findRetainedApprovals(db: DbClient, reviewCaseId: string) {
  return db.retainedApproval.findMany({ where: { reviewCaseId } })
}

export function createRetainedApproval(
  db: DbClient,
  data: Prisma.RetainedApprovalUncheckedCreateInput
) {
  return db.retainedApproval.create({ data })
}
