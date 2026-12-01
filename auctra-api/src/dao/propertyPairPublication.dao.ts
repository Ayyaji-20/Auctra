import type { DbClient } from '../infra/db'
import type { Prisma } from '@prisma/client'
import { lockRowByUpdatedAt } from './rowLock'

export async function lockPropertyForPublication(
  tx: Prisma.TransactionClient,
  id: string
) {
  await lockRowByUpdatedAt(
    () =>
      tx.property.findUnique({ where: { id }, select: { updatedAt: true } }),
    (updatedAt) =>
      tx.property.updateMany({
        where: { id, updatedAt },
        data: { updatedAt }
      })
  )
}

export function findLatestMaterializedReviewCase(
  db: DbClient,
  propertyId: string
) {
  return db.reviewCase.findFirst({
    where: {
      canonicalPropertyId: propertyId,
      status: 'APPROVED'
    },
    orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, version: true, approvalCycle: true }
  })
}

export function findReviewCaseApprovalRecord(
  db: DbClient,
  reviewCaseId: string
) {
  return db.reviewCase.findUnique({
    where: { id: reviewCaseId },
    select: { approvalRecord: true }
  })
}

export async function findLockedPublicationAuction(
  tx: Prisma.TransactionClient,
  id: string
) {
  await lockRowByUpdatedAt(
    () => tx.auction.findUnique({ where: { id }, select: { updatedAt: true } }),
    (updatedAt) =>
      tx.auction.updateMany({
        where: { id, updatedAt },
        data: { updatedAt }
      })
  )
  return tx.auction.findUnique({ where: { id } })
}

/** True when this cycle was submitted through the paired property + auction workflow. */
export async function isPairedSubmissionCycle(
  db: DbClient,
  reviewCaseId: string,
  cycle: number
) {
  const row = await db.reviewCase.findUnique({
    where: { id: reviewCaseId },
    select: { pairedCycle: true }
  })
  return row?.pairedCycle === cycle
}
