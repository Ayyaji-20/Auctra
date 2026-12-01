import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

/**
 * Typed reads for the catalogue workflow lists. Classification into workflow
 * buckets, filtering, counting and paging live in
 * operations/catalogue/catalogueWorkflow*.ts.
 */
const workflowAuctionSelect = {
  id: true,
  publicId: true,
  referenceNumber: true,
  sourceAuctionId: true,
  sourceListingId: true,
  bankName: true,
  status: true,
  auctionStartsAt: true,
  reservePrice: true,
  currency: true,
  updatedAt: true,
  sourceListing: { select: { source: { select: { code: true } } } }
} satisfies Prisma.AuctionSelect

const workflowPropertySelect = {
  id: true,
  publicId: true,
  referenceNumber: true,
  title: true,
  addressLine: true,
  city: true,
  stateCode: true,
  propertyTypeCode: true,
  status: true,
  unpublishedAt: true,
  updatedAt: true,
  auctions: { select: workflowAuctionSelect }
} satisfies Prisma.PropertySelect

const workflowReviewCaseSelect = {
  id: true,
  referenceNumber: true,
  status: true,
  canonicalPropertyId: true,
  approvalCycle: true,
  approvalState: true,
  submittedForApprovalAt: true,
  recrawlReset: true,
  awaitingPublishAt: true,
  openedAt: true,
  closedAt: true,
  updatedAt: true,
  approvalSteps: {
    select: {
      cycle: true,
      level: true,
      status: true,
      // Present only when a Super Admin decided the step.
      decidedBy: {
        select: {
          groupMemberships: {
            where: { group: { code: 'SUPER_ADMIN' } },
            select: { groupId: true },
            take: 1
          }
        }
      }
    }
  },
  candidates: {
    where: { queueDisposition: { not: 'HIDDEN_DUPLICATE' } },
    // QUEUE sorts first among the remaining dispositions (enum declaration order).
    orderBy: [
      { queueDisposition: 'asc' },
      { observedAt: 'desc' },
      { id: 'desc' }
    ],
    take: 1,
    select: {
      status: true,
      linkedPropertyId: true,
      linkedSourceListingId: true,
      rawData: true,
      normalizedData: true,
      correctedData: true,
      batch: {
        select: { crawlRun: { select: { source: { select: { code: true } } } } }
      }
    }
  }
} satisfies Prisma.ReviewCaseSelect

export type WorkflowAuctionRecord = Prisma.AuctionGetPayload<{
  select: typeof workflowAuctionSelect
}>
export type WorkflowPropertyRecord = Prisma.PropertyGetPayload<{
  select: typeof workflowPropertySelect
}>
export type WorkflowReviewCaseRecord = Prisma.ReviewCaseGetPayload<{
  select: typeof workflowReviewCaseSelect
}>

export function findWorkflowProperties(db: DbClient, ids?: string[]) {
  return db.property.findMany({
    where: {
      status: { in: ['DRAFT', 'ACTIVE', 'ARCHIVED'] },
      ...(ids ? { id: { in: ids } } : {})
    },
    select: workflowPropertySelect
  })
}

/**
 * Review cases that can appear in the workflow, optionally only those that
 * may belong to the given workflow groups (property ids, or ids of cases
 * without a property).
 */
function workflowReviewCaseWhere(
  groupKeys?: string[]
): Prisma.ReviewCaseWhereInput {
  const visible: Prisma.ReviewCaseWhereInput[] = [
    { status: { in: ['OPEN', 'APPROVED', 'REJECTED'] } },
    { OR: [{ status: { not: 'OPEN' } }, { approvalCycle: { gt: 0 } }] },
    { candidates: { some: { queueDisposition: { not: 'HIDDEN_DUPLICATE' } } } }
  ]
  if (groupKeys)
    visible.push({
      OR: [
        { id: { in: groupKeys } },
        { canonicalPropertyId: { in: groupKeys } },
        {
          canonicalPropertyId: null,
          candidates: { some: { linkedPropertyId: { in: groupKeys } } }
        }
      ]
    })
  return { AND: visible }
}

export function findWorkflowReviewCases(db: DbClient, groupKeys?: string[]) {
  return db.reviewCase.findMany({
    where: workflowReviewCaseWhere(groupKeys),
    select: workflowReviewCaseSelect
  })
}

const groupInputSelect = {
  id: true,
  canonicalPropertyId: true,
  candidates: {
    where: workflowReviewCaseSelect.candidates.where,
    orderBy: workflowReviewCaseSelect.candidates.orderBy,
    take: 1,
    select: { linkedPropertyId: true }
  }
} satisfies Prisma.ReviewCaseSelect

/** Every workflow group key source, without the row data. */
export async function findWorkflowPropertyIdPage(
  db: DbClient,
  afterId: string | undefined,
  take: number
): Promise<string[]> {
  const rows = await db.property.findMany({
    where: {
      status: { in: ['DRAFT', 'ACTIVE', 'ARCHIVED'] },
      ...(afterId ? { id: { gt: afterId } } : {})
    },
    orderBy: { id: 'asc' },
    take,
    select: { id: true }
  })
  return rows.map((row) => row.id)
}

export async function findWorkflowGroupInputPage(
  db: DbClient,
  afterId: string | undefined,
  take: number
) {
  return db.reviewCase.findMany({
    where: {
      AND: [workflowReviewCaseWhere(), afterId ? { id: { gt: afterId } } : {}]
    },
    orderBy: { id: 'asc' },
    take,
    select: groupInputSelect
  })
}

/** The case's workflow group inputs, whether or not it is visible in the workflow. */
export function findWorkflowReviewCaseGroupInput(db: DbClient, id: string) {
  return db.reviewCase.findUnique({ where: { id }, select: groupInputSelect })
}
