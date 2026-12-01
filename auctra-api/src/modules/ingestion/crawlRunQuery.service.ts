import type { FastifyInstance } from 'fastify'
import type { CrawlRunStatus, Prisma } from '@prisma/client'
import {
  crawlRunOperatorInclude,
  findAccessibleCrawlRun,
  findManyCrawlRuns
} from '../../dao/crawlRun.dao'
import { findBatchCountStatsForRun } from '../../dao/ingestionBatch.dao'
import { countCandidatesForCrawlRun } from '../../dao/ingestionCandidate.dao'
import { NotFoundError } from '../../http/errors'
import {
  clampLimit,
  cursorWhereDesc,
  decodeCursor,
  pageFromRows
} from '../../http/pagination'
import type { Principal } from '../../lib/principal'
import { isScraperPrincipal, scraperScopeWhere } from '../../lib/principal'
import type {
  CrawlRunDetailOut,
  CrawlRunListItemOut,
  ListCrawlRunsFilters,
  PaginatedItems
} from '../../interfaces/ingestionQuery.interface'
import { RUN_LIMITS } from './crawlRunLifecycle'

function toListItem(
  run: Prisma.CrawlRunGetPayload<{
    include: typeof crawlRunOperatorInclude
  }>
): CrawlRunListItemOut {
  return {
    crawlRunId: run.id,
    clientRunId: run.clientRunId,
    sourceId: run.sourceId,
    sourceCode: run.source.code,
    scraperId: run.scraperId,
    scraperCode: run.scraper.code,
    mode: run.runMode,
    status: run.status,
    isComplete: run.isComplete,
    lastAcceptedSequence: run.lastSequence,
    receivedCount: run.receivedCount,
    validCount: run.validCount,
    invalidCount: run.invalidCount,
    startedAt: run.startedAt.toISOString(),
    endedAt: run.endedAt?.toISOString() ?? null,
    lastBatchAt: run.lastBatchAt?.toISOString() ?? null,
    failureCode: run.failureCode
  }
}

async function buildReconciliation(
  fastify: FastifyInstance,
  run: {
    id: string
    receivedCount: number
    validCount: number
    invalidCount: number
    discoveredCount: number | null
    locallyRejectedCount: number | null
  }
) {
  const batches = await findBatchCountStatsForRun(fastify.prisma, run.id)
  const candidateCount = await countCandidatesForCrawlRun(
    fastify.prisma,
    run.id
  )

  const batchRecordTotal = batches.reduce(
    (sum, batch) => sum + batch.recordCount,
    0
  )
  const batchValidTotal = batches.reduce(
    (sum, batch) => sum + batch.validCount,
    0
  )
  const batchInvalidTotal = batches.reduce(
    (sum, batch) => sum + batch.invalidCount,
    0
  )

  return {
    batchCount: batches.length,
    candidateCount,
    countersMatch:
      run.receivedCount === batchRecordTotal &&
      run.validCount === batchValidTotal &&
      run.invalidCount === batchInvalidTotal &&
      candidateCount === batchRecordTotal,
    discoveredCount: run.discoveredCount,
    locallyRejectedCount: run.locallyRejectedCount
  }
}

async function resolveOperatorFilters(
  filters: ListCrawlRunsFilters
): Promise<Prisma.CrawlRunWhereInput> {
  const where: Prisma.CrawlRunWhereInput = {}

  if (filters.sourceId) {
    where.sourceId = filters.sourceId
  }
  if (filters.scraperId) {
    where.scraperId = filters.scraperId
  }
  if (filters.status) {
    where.status = filters.status as CrawlRunStatus
  }
  if (filters.startedAfter || filters.startedBefore) {
    where.startedAt = {
      ...(filters.startedAfter ? { gte: filters.startedAfter } : {}),
      ...(filters.startedBefore ? { lte: filters.startedBefore } : {})
    }
  }

  return where
}

export async function listCrawlRuns(
  fastify: FastifyInstance,
  principal: Principal,
  filters: ListCrawlRunsFilters,
  options: { cursor?: string; limit?: number }
): Promise<PaginatedItems<CrawlRunListItemOut>> {
  const limit = clampLimit(options.limit)
  const operatorWhere = isScraperPrincipal(principal)
    ? {}
    : await resolveOperatorFilters(filters)

  const where: Prisma.CrawlRunWhereInput = {
    ...scraperScopeWhere(principal),
    ...operatorWhere
  }

  if (options.cursor) {
    const decoded = decodeCursor(options.cursor)
    Object.assign(where, cursorWhereDesc('startedAt', decoded))
  }

  const runs = await findManyCrawlRuns(fastify.prisma, where, limit + 1)
  const { page, nextCursor } = pageFromRows(runs, limit, (run) => ({
    sortValue: run.startedAt.toISOString(),
    id: run.id
  }))

  return { items: page.map(toListItem), nextCursor }
}

async function findAccessibleRun(
  fastify: FastifyInstance,
  principal: Principal,
  crawlRunId: string
) {
  const run = await findAccessibleCrawlRun(fastify.prisma, {
    id: crawlRunId,
    ...scraperScopeWhere(principal)
  })

  if (!run) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }

  return run
}

export async function getCrawlRunDetail(
  fastify: FastifyInstance,
  principal: Principal,
  crawlRunId: string
): Promise<CrawlRunDetailOut> {
  const run = await findAccessibleRun(fastify, principal, crawlRunId)
  const reconciliation = await buildReconciliation(fastify, run)

  return {
    crawlRunId: run.id,
    clientRunId: run.clientRunId,
    contractVersion: run.contractVersion,
    scraperVersion: run.scraperVersion,
    sourceId: run.sourceId,
    sourceCode: run.source.code,
    scraperId: run.scraperId,
    scraperCode: run.scraper.code,
    mode: run.runMode,
    status: run.status,
    isComplete: run.isComplete,
    lastAcceptedSequence: run.lastSequence,
    receivedCount: run.receivedCount,
    validCount: run.validCount,
    invalidCount: run.invalidCount,
    startedAt: run.startedAt.toISOString(),
    endedAt: run.endedAt?.toISOString() ?? null,
    lastBatchAt: run.lastBatchAt?.toISOString() ?? null,
    failureCode: run.failureCode,
    failureSummary: run.failureSummary,
    scope: run.scope,
    limits: RUN_LIMITS,
    reconciliation
  }
}

// this is used to check if the scraper has access to the crawl run
export async function assertCrawlRunAccessible(
  fastify: FastifyInstance,
  principal: Principal,
  crawlRunId: string
) {
  return findAccessibleRun(fastify, principal, crawlRunId)
}
