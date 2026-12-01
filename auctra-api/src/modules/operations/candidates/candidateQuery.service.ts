import type { CandidateStatus, Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import type {
  ListOperationsCandidatesFilters,
  OperationsCandidateListOut,
  OperationsCandidateSummaryOut
} from '../../../interfaces/operationsCandidate.interface'
import {
  clampLimit,
  cursorWhereDesc,
  decodeCursor,
  pageFromRows
} from '../../../http/pagination'
import { mapValidationErrors } from '../../../lib/validationErrors'
import {
  countIngestionCandidates,
  findManyOperationsCandidates,
  operationsCandidateListInclude
} from '../../../dao/ingestionCandidate.dao'
import {
  computeChangeFlagsFromListing,
  deriveObservationResolution
} from './candidateObservation'

const DEFAULT_REVIEW_STATUSES: CandidateStatus[] = ['DRAFT', 'INVALID']

function buildWhere(
  filters: ListOperationsCandidatesFilters,
  cursor?: string
): Prisma.IngestionCandidateWhereInput {
  const where: Prisma.IngestionCandidateWhereInput = {}

  if (filters.hasValidationErrors === true) {
    where.OR = [{ status: 'INVALID' }, { validationErrors: { some: {} } }]
  } else if (filters.hasValidationErrors === false) {
    where.status = { not: 'INVALID' }
    where.validationErrors = { none: {} }
  } else if (filters.status) {
    where.status = filters.status
  } else {
    where.status = { in: DEFAULT_REVIEW_STATUSES }
  }

  if (filters.observedAfter || filters.observedBefore) {
    where.observedAt = {
      ...(filters.observedAfter ? { gte: filters.observedAfter } : {}),
      ...(filters.observedBefore ? { lte: filters.observedBefore } : {})
    }
  }

  const crawlRunFilter: Prisma.CrawlRunWhereInput = {}
  if (filters.crawlRunId) {
    crawlRunFilter.id = filters.crawlRunId
  }
  if (filters.sourceId) {
    crawlRunFilter.sourceId = filters.sourceId
  }
  if (Object.keys(crawlRunFilter).length > 0) {
    where.batch = { crawlRun: crawlRunFilter }
  }

  if (filters.resolution) {
    where.observationResolution = filters.resolution
  }

  if (filters.assetClass) {
    where.assetClass = filters.assetClass
  }

  if (cursor) {
    const cursorClause = cursorWhereDesc('observedAt', decodeCursor(cursor))
    where.AND = Array.isArray(where.AND)
      ? [...where.AND, cursorClause]
      : where.AND
        ? [where.AND, cursorClause]
        : [cursorClause]
  }

  return where
}

function toSummary(
  candidate: Prisma.IngestionCandidateGetPayload<{
    include: typeof operationsCandidateListInclude
  }>
): OperationsCandidateSummaryOut {
  const linkage = candidate.linkedSourceListingId ? 'LINKED' : 'NO_MATCH'
  const changeFlags = candidate.linkedSourceListing
    ? computeChangeFlagsFromListing(candidate.linkedSourceListing, candidate)
    : null

  const resolution = deriveObservationResolution({
    storedResolution: candidate.observationResolution,
    linkage,
    changeFlags,
    status: candidate.status,
    candidateAuditResolution: null,
    listingAuditResolution: null
  })

  return {
    candidateId: candidate.id,
    recordKey: candidate.recordKey,
    sourceRecordId: candidate.sourceRecordId,
    sourceUrl: candidate.sourceUrl,
    observedAt: candidate.observedAt.toISOString(),
    status: candidate.status,
    sourceId: candidate.batch.crawlRun.sourceId,
    sourceCode: candidate.batch.crawlRun.source.code,
    crawlRunId: candidate.batch.crawlRun.id,
    batchId: candidate.batch.batchId,
    batchSequence: candidate.batch.sequence,
    linkage,
    resolution,
    changeFlags,
    assetClass: candidate.assetClass,
    errorCount: candidate.validationErrors.length,
    errors: mapValidationErrors(candidate.validationErrors)
  }
}

export async function listOperationsCandidates(
  fastify: FastifyInstance,
  filters: ListOperationsCandidatesFilters,
  options: { cursor?: string; limit?: number }
): Promise<
  OperationsCandidateListOut & { nextCursor: string | null; limit: number }
> {
  const pageLimit = clampLimit(options.limit)
  const where = buildWhere(filters, options.cursor)

  const [total, candidates] = await Promise.all([
    countIngestionCandidates(fastify.prisma, where),
    findManyOperationsCandidates(fastify.prisma, where, pageLimit + 1)
  ])

  const { page, nextCursor } = pageFromRows(
    candidates,
    pageLimit,
    (candidate) => ({
      sortValue: candidate.observedAt.toISOString(),
      id: candidate.id
    })
  )

  return {
    items: page.map((candidate) => toSummary(candidate)),
    total,
    limit: pageLimit,
    nextCursor
  }
}
