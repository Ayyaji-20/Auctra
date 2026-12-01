import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

/** Fetch graph for listCandidatesForRun; HTTP mapping lives in ingestion/candidateQuery.service.ts. */
export const candidateQueryInclude = {
  validationErrors: true,
  batch: { select: { batchId: true, sequence: true } }
} as const

/** Fetch graph for listOperationsCandidates; HTTP mapping lives in operations/candidates/candidateQuery.service.ts. */
export const operationsCandidateListInclude = {
  validationErrors: true,
  linkedSourceListing: true,
  batch: {
    include: {
      crawlRun: { include: { source: true, scraper: true } }
    }
  }
} as const

/** Fetch graph for getOperationsCandidateDetail; HTTP mapping lives in operations/candidates/candidateDetail.service.ts. */
export const operationsCandidateDetailInclude = {
  validationErrors: true,
  linkedSourceListing: true,
  linkedProperty: true,
  reviewCase: { select: { awaitingPublishAt: true } },
  batch: {
    include: {
      crawlRun: { include: { source: true, scraper: true } }
    }
  }
} as const

/** Fetch graph for correctOperationsCandidate; HTTP mapping lives in operations/candidates/candidateCorrection.service.ts. */
export const candidateCorrectionInclude = {
  validationErrors: true,
  reviewCase: {
    select: {
      id: true,
      status: true,
      version: true,
      awaitingPublishAt: true,
      approvalCycle: true
    }
  }
} as const

export async function countCandidatesForCrawlRun(
  db: DbClient,
  crawlRunId: string
) {
  return db.ingestionCandidate.count({
    where: { batch: { crawlRunId } }
  })
}

export async function findManyCandidatesForRun(
  db: DbClient,
  where: Prisma.IngestionCandidateWhereInput,
  take: number
) {
  return db.ingestionCandidate.findMany({
    where,
    include: candidateQueryInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take
  })
}

export async function findCandidateIdentityRowsForRun(
  db: DbClient,
  crawlRunId: string
) {
  return db.ingestionCandidate.findMany({
    where: {
      batch: { crawlRunId },
      status: { not: 'INVALID' }
    },
    select: {
      sourceRecordId: true,
      normalizedData: true
    }
  })
}

export async function updateIngestionCandidateById(
  db: DbClient,
  id: string,
  data: Prisma.XOR<
    Prisma.IngestionCandidateUpdateInput,
    Prisma.IngestionCandidateUncheckedUpdateInput
  >
) {
  return db.ingestionCandidate.update({
    where: { id },
    data
  })
}

export type SourceIdentityCandidateQuery = {
  sourceId: string
  sourceRecordId: string | null
  fallbackIdentityHash: string | null
}

function sourceIdentityWhere(input: SourceIdentityCandidateQuery) {
  if (input.sourceRecordId) {
    return { sourceRecordId: input.sourceRecordId }
  }
  if (input.fallbackIdentityHash) {
    return {
      sourceRecordId: null,
      fallbackIdentityHash: input.fallbackIdentityHash
    }
  }
  return null
}

/** Find the newest queued candidate for one source listing within a review case. */
export async function findLatestQueuedCandidateForSourceIdentity(
  db: DbClient,
  input: SourceIdentityCandidateQuery & { reviewCaseId: string }
) {
  const identityWhere = sourceIdentityWhere(input)
  if (!identityWhere) {
    return null
  }

  return db.ingestionCandidate.findFirst({
    where: {
      reviewCaseId: input.reviewCaseId,
      queueDisposition: 'QUEUE',
      batch: { crawlRun: { sourceId: input.sourceId } },
      ...identityWhere
    },
    orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      observedAt: true,
      identityHash: true,
      contentHash: true,
      correctedData: true
    }
  })
}

/** List queued versions of one source listing within a review case. */
export async function findQueuedCandidatesForSourceIdentity(
  db: DbClient,
  input: SourceIdentityCandidateQuery & { reviewCaseId: string }
) {
  const identityWhere = sourceIdentityWhere(input)
  if (!identityWhere) {
    return []
  }

  return db.ingestionCandidate.findMany({
    where: {
      reviewCaseId: input.reviewCaseId,
      queueDisposition: 'QUEUE',
      batch: { crawlRun: { sourceId: input.sourceId } },
      ...identityWhere
    },
    select: {
      id: true,
      version: true,
      observedAt: true,
      identityHash: true,
      contentHash: true
    },
    orderBy: [{ observedAt: 'desc' }, { id: 'desc' }]
  })
}

/** Fetch optimistic-lock versions for every currently queued candidate in a case. */
export async function findQueuedCandidateVersionsForReviewCase(
  db: DbClient,
  reviewCaseId: string
) {
  return db.ingestionCandidate.findMany({
    where: { reviewCaseId, queueDisposition: 'QUEUE' },
    select: { id: true, version: true }
  })
}

/** Resolve an open review-case subject through a queued source-listing identity. */
export async function findOpenReviewCaseSubjectKeyBySourceIdentity(
  db: DbClient,
  input: SourceIdentityCandidateQuery
) {
  const identityWhere = sourceIdentityWhere(input)
  if (!identityWhere) {
    return null
  }

  const row = await db.ingestionCandidate.findFirst({
    where: {
      queueDisposition: 'QUEUE',
      reviewCase: { status: 'OPEN' },
      batch: { crawlRun: { sourceId: input.sourceId } },
      ...identityWhere
    },
    orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
    select: {
      reviewCase: { select: { reviewSubjectKey: true } }
    }
  })
  return row?.reviewCase?.reviewSubjectKey ?? null
}

export async function findIngestionCandidateByIdOrThrow(
  db: DbClient,
  id: string
) {
  return db.ingestionCandidate.findUniqueOrThrow({ where: { id } })
}

export async function countIngestionCandidates(
  db: DbClient,
  where: Prisma.IngestionCandidateWhereInput
) {
  return db.ingestionCandidate.count({ where })
}

export async function findManyOperationsCandidates(
  db: DbClient,
  where: Prisma.IngestionCandidateWhereInput,
  take: number
) {
  return db.ingestionCandidate.findMany({
    where,
    include: operationsCandidateListInclude,
    orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
    take
  })
}

export async function findOperationsCandidateDetail(db: DbClient, id: string) {
  return db.ingestionCandidate.findUnique({
    where: { id },
    include: operationsCandidateDetailInclude
  })
}

export async function findCandidateForCorrection(db: DbClient, id: string) {
  return db.ingestionCandidate.findUnique({
    where: { id },
    include: candidateCorrectionInclude
  })
}

export async function updateIngestionCandidateByIdAndVersion(
  db: DbClient,
  id: string,
  version: number,
  data: Prisma.XOR<
    Prisma.IngestionCandidateUpdateManyMutationInput,
    Prisma.IngestionCandidateUncheckedUpdateManyInput
  >
) {
  return db.ingestionCandidate.updateMany({
    where: { id, version },
    data
  })
}

export async function updateIngestionCandidates(
  db: DbClient,
  where: Prisma.IngestionCandidateWhereInput,
  data: Prisma.XOR<
    Prisma.IngestionCandidateUpdateManyMutationInput,
    Prisma.IngestionCandidateUncheckedUpdateManyInput
  >
) {
  return db.ingestionCandidate.updateMany({ where, data })
}

/** Finds valid candidates in a batch that have not yet been observed. */
export async function findUnobservedValidCandidatesForBatch(
  db: DbClient,
  crawlRunId: string,
  batchId: string
) {
  return db.ingestionCandidate.findMany({
    where: {
      status: 'VALID',
      batch: { crawlRunId, batchId }
    },
    select: {
      id: true,
      recordKey: true,
      rawData: true,
      batch: {
        select: {
          crawlRun: { select: { sourceId: true } }
        }
      }
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })
}

export async function countQueuedPendingReviewCandidates(db: DbClient) {
  return db.ingestionCandidate.count({
    where: {
      status: { in: ['DRAFT', 'PENDING_APPROVAL'] },
      queueDisposition: 'QUEUE'
    }
  })
}

/** The approved candidate a property was materialised from (base record for direct edits). */
export async function findLatestApprovedCandidateForProperty(
  db: DbClient,
  propertyId: string
) {
  return db.ingestionCandidate.findFirst({
    where: { linkedPropertyId: propertyId, status: 'APPROVED' },
    orderBy: { createdAt: 'desc' }
  })
}

export async function findCandidateReviewCaseId(
  db: DbClient,
  id: string
): Promise<string | null> {
  const row = await db.ingestionCandidate.findUnique({
    where: { id },
    select: { reviewCaseId: true }
  })
  return row?.reviewCaseId ?? null
}

export async function findLatestCandidateDataForReviewCase(
  db: DbClient,
  reviewCaseId: string
) {
  const row = await db.ingestionCandidate.findFirst({
    where: { reviewCaseId },
    orderBy: { createdAt: 'desc' },
    select: { normalizedData: true }
  })
  return row?.normalizedData ?? null
}
