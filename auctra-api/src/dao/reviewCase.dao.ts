import type {
  CatalogueActionIntent,
  Prisma,
  ReviewCaseType
} from '@prisma/client'
import type { DbClient } from '../infra/db'
import { cursorWhereDesc } from '../http/pagination'
import { lockRowByUpdatedAt } from './rowLock'

export async function lockReviewCaseForApproval(
  tx: Prisma.TransactionClient,
  id: string
) {
  await lockRowByUpdatedAt(
    () =>
      tx.reviewCase.findUnique({ where: { id }, select: { updatedAt: true } }),
    (updatedAt) =>
      tx.reviewCase.updateMany({
        where: { id, updatedAt },
        data: { updatedAt }
      })
  )
}

const openCaseBySubject = {
  candidates: {
    where: { queueDisposition: 'QUEUE' as const },
    orderBy: { observedAt: 'asc' as const },
    take: 1
  },
  approvalSteps: {
    select: {
      cycle: true,
      status: true,
      level: true,
      decidedAt: true,
      group: { select: { code: true, name: true } }
    }
  }
}

const reviewCaseApprovalStepListInclude = {
  include: {
    group: { select: { id: true, code: true, name: true } },
    decidedBy: { select: { id: true, displayName: true } }
  },
  orderBy: [
    { cycle: 'desc' as const },
    { level: 'asc' as const },
    { id: 'asc' as const }
  ]
}

/** Fetch graph for listReviewCases; HTTP mapping lives in reviewCases/reviewCaseQuery.service.ts. */
export const reviewCaseListInclude = {
  candidates: {
    include: {
      validationErrors: true,
      batch: { include: { crawlRun: { include: { source: true } } } }
    },
    orderBy: { observedAt: 'asc' as const }
  },
  approvalSteps: reviewCaseApprovalStepListInclude
} as const

/** Fetch graph for getReviewCaseDetail; HTTP mapping lives in reviewCases/reviewCaseDetail.service.ts. */
export const reviewCaseDetailInclude = {
  candidates: {
    include: {
      validationErrors: true,
      linkedProperty: true,
      linkedSourceListing: true,
      batch: { include: { crawlRun: { include: { source: true } } } }
    },
    orderBy: { observedAt: 'asc' as const }
  },
  approvalSteps: reviewCaseApprovalStepListInclude
} as const

export async function findOpenReviewCaseBySubject(
  db: DbClient,
  reviewSubjectKey: string
) {
  return db.reviewCase.findFirst({
    where: { reviewSubjectKey, status: 'OPEN' },
    include: openCaseBySubject
  })
}

export async function lockOpenReviewCaseBySubject(
  db: DbClient,
  reviewSubjectKey: string
) {
  const openCase = await findOpenReviewCaseBySubject(db, reviewSubjectKey)
  if (!openCase) {
    return null
  }
  await db.reviewCase.update({
    where: { id: openCase.id },
    data: { updatedAt: new Date() }
  })
  return (await findOpenReviewCaseBySubject(db, reviewSubjectKey)) ?? openCase
}

export async function createOpenReviewCase(
  db: DbClient,
  data: {
    reviewSubjectKey: string
    caseType: ReviewCaseType
    catalogueActionIntent: CatalogueActionIntent
    canonicalPropertyId: string | null
    propertyFingerprint?: string | null
    hasPossibleDuplicate?: boolean
  }
) {
  return db.reviewCase.create({
    data: {
      reviewSubjectKey: data.reviewSubjectKey,
      caseType: data.caseType,
      status: 'OPEN',
      catalogueActionIntent: data.catalogueActionIntent,
      canonicalPropertyId: data.canonicalPropertyId,
      propertyFingerprint: data.propertyFingerprint ?? null,
      hasPossibleDuplicate: data.hasPossibleDuplicate ?? false
    }
  })
}

export async function updateOpenReviewCaseType(
  db: DbClient,
  id: string,
  data: {
    caseType: ReviewCaseType
    catalogueActionIntent: CatalogueActionIntent
  }
) {
  return db.reviewCase.update({
    where: { id },
    data: {
      caseType: data.caseType,
      catalogueActionIntent: data.catalogueActionIntent,
      version: { increment: 1 }
    }
  })
}

export async function findManyReviewCases(
  db: DbClient,
  where: Prisma.ReviewCaseWhereInput,
  take: number
) {
  return db.reviewCase.findMany({
    where,
    include: reviewCaseListInclude,
    orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
    take
  })
}

export async function findReviewCaseDetail(db: DbClient, id: string) {
  return db.reviewCase.findUnique({
    where: { id },
    include: reviewCaseDetailInclude
  })
}

export function findReviewCaseAwaitingPublishAt(db: DbClient, id: string) {
  return db.reviewCase.findUnique({
    where: { id },
    select: { awaitingPublishAt: true }
  })
}

export function findReviewCaseApprovalVersion(db: DbClient, id: string) {
  return db.reviewCase.findUnique({
    where: { id },
    select: { version: true, approvalCycle: true }
  })
}

export async function updateOpenReviewCaseByIdAndVersion(
  db: DbClient,
  id: string,
  version: number,
  data: Prisma.XOR<
    Prisma.ReviewCaseUpdateManyMutationInput,
    Prisma.ReviewCaseUncheckedUpdateManyInput
  >
) {
  return db.reviewCase.updateMany({
    where: { id, status: 'OPEN', version },
    data
  })
}

export async function updateReviewCaseById(
  db: DbClient,
  id: string,
  data: Prisma.XOR<
    Prisma.ReviewCaseUpdateInput,
    Prisma.ReviewCaseUncheckedUpdateInput
  >
) {
  return db.reviewCase.update({ where: { id }, data })
}

export async function updateManyReviewCases(
  db: DbClient,
  where: Prisma.ReviewCaseWhereInput,
  data: Prisma.XOR<
    Prisma.ReviewCaseUpdateManyMutationInput,
    Prisma.ReviewCaseUncheckedUpdateManyInput
  >
) {
  return db.reviewCase.updateMany({ where, data })
}

export async function countOpenReviewCases(db: DbClient) {
  return db.reviewCase.count({ where: { status: 'OPEN' } })
}

export async function findOldestOpenReviewCaseOpenedAt(db: DbClient) {
  return db.reviewCase.findFirst({
    where: { status: 'OPEN' },
    orderBy: { openedAt: 'asc' },
    select: { openedAt: true }
  })
}

export async function findOpenReviewCaseCandidateCounts(db: DbClient) {
  return db.reviewCase.findMany({
    where: { status: 'OPEN' },
    select: {
      _count: { select: { candidates: true } }
    }
  })
}

/** Open cases with this exact address key, or with a candidate in one of these city spellings. */
export async function findOpenReviewCasesForHint(
  db: DbClient,
  params: {
    propertyFingerprint?: string
    cities?: string[]
    excludeCaseId?: string
    take: number
  }
) {
  const match: Prisma.ReviewCaseWhereInput = params.propertyFingerprint
    ? { propertyFingerprint: params.propertyFingerprint }
    : {
        candidates: {
          some: {
            OR: (params.cities ?? []).map((city) => ({
              normalizedData: {
                path: ['property', 'address', 'city'],
                string_contains: city,
                mode: 'insensitive'
              }
            }))
          }
        }
      }
  return db.reviewCase.findMany({
    where: {
      status: 'OPEN',
      ...(params.excludeCaseId ? { id: { not: params.excludeCaseId } } : {}),
      ...match
    },
    include: {
      candidates: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { normalizedData: true, rawData: true }
      }
    },
    orderBy: { updatedAt: 'desc' },
    take: params.take
  })
}

/** The approved update to a live property that is waiting for a publisher. */
export async function findAwaitingPublishReviewCase(
  db: DbClient,
  propertyId: string
) {
  return db.reviewCase.findFirst({
    where: {
      canonicalPropertyId: propertyId,
      status: 'OPEN',
      awaitingPublishAt: { not: null }
    },
    select: { id: true, version: true, approvalCycle: true }
  })
}

const waitingPropertyUpdateWhere = {
  status: 'OPEN',
  awaitingPublishAt: { not: null },
  canonicalPropertyId: { not: null }
} satisfies Prisma.ReviewCaseWhereInput

/** Open cases whose approved update is waiting, newest signoff first. */
export async function findWaitingPropertyUpdatePage(
  db: DbClient,
  params: { take: number; cursor?: { sortValue: string; id: string } }
) {
  const where: Prisma.ReviewCaseWhereInput = { ...waitingPropertyUpdateWhere }
  if (params.cursor) {
    where.AND = [cursorWhereDesc('awaitingPublishAt', params.cursor)]
  }
  return db.reviewCase.findMany({
    where,
    orderBy: [{ awaitingPublishAt: 'desc' }, { id: 'desc' }],
    take: params.take,
    select: {
      id: true,
      awaitingPublishAt: true,
      canonicalPropertyId: true
    }
  })
}

export async function countWaitingPropertyUpdates(db: DbClient) {
  return db.reviewCase.count({ where: waitingPropertyUpdateWhere })
}

export async function findReviewCaseNavigationTarget(db: DbClient, id: string) {
  return db.reviewCase.findUnique({
    where: { id },
    select: { id: true, referenceNumber: true, openedAt: true, status: true }
  })
}

/** Keyset page of review-case ids for full reindex. */
export async function findReviewCaseIdsPage(
  db: DbClient,
  afterId: string | undefined,
  take: number
) {
  const rows = await db.reviewCase.findMany({
    where: afterId ? { id: { gt: afterId } } : undefined,
    orderBy: { id: 'asc' },
    take,
    select: { id: true }
  })
  return rows.map((row) => row.id)
}

export async function findExistingReviewCaseIds(
  db: DbClient,
  ids: string[]
): Promise<Set<string>> {
  const rows = await db.reviewCase.findMany({
    where: { id: { in: ids } },
    select: { id: true }
  })
  return new Set(rows.map((row) => row.id))
}

export async function findOpenReviewCaseKeysByFingerprint(
  db: DbClient,
  propertyFingerprint: string,
  take: number
) {
  return db.reviewCase.findMany({
    where: { status: 'OPEN', propertyFingerprint },
    select: { id: true, canonicalPropertyId: true, reviewSubjectKey: true },
    take
  })
}
