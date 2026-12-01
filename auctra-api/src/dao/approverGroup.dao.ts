import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export const approverGroupInclude = {
  group: { select: { id: true, name: true, code: true, status: true } }
} as const

export async function findApproverGroups(db: DbClient) {
  return db.approverGroup.findMany({
    include: approverGroupInclude,
    orderBy: [{ level: 'asc' as const }, { createdAt: 'asc' as const }]
  })
}

export async function countApproverGroups(db: DbClient) {
  return db.approverGroup.count()
}

export async function findApproverGroupById(db: DbClient, id: string) {
  return db.approverGroup.findUnique({
    where: { id },
    include: approverGroupInclude
  })
}

export async function findApproverGroupByGroupId(
  db: DbClient,
  groupId: string
) {
  return db.approverGroup.findUnique({
    where: { groupId },
    include: approverGroupInclude
  })
}

export async function createApproverGroup(
  db: DbClient,
  data: { level: number; groupId: string; required: boolean }
) {
  return db.approverGroup.create({
    data,
    include: approverGroupInclude
  })
}

export async function deleteApproverGroupById(db: DbClient, id: string) {
  return db.approverGroup.delete({
    where: { id }
  })
}

export type ApproverGroupRecord = Prisma.ApproverGroupGetPayload<{
  include: typeof approverGroupInclude
}>
