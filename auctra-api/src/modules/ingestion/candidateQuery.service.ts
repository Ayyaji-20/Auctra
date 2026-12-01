import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { findManyCandidatesForRun } from '../../dao/ingestionCandidate.dao'
import {
  clampLimit,
  cursorWhereDesc,
  decodeCursor,
  pageFromRows
} from '../../http/pagination'
import type { Principal } from '../../lib/principal'
import { mapValidationErrors } from '../../lib/validationErrors'
import type {
  CandidateSummaryOut,
  ListCandidatesFilters,
  PaginatedItems
} from '../../interfaces/ingestionQuery.interface'
import { assertCrawlRunAccessible } from './crawlRunQuery.service'

export async function listCandidatesForRun(
  fastify: FastifyInstance,
  principal: Principal,
  crawlRunId: string,
  filters: ListCandidatesFilters,
  options: { cursor?: string; limit?: number }
): Promise<PaginatedItems<CandidateSummaryOut>> {
  await assertCrawlRunAccessible(fastify, principal, crawlRunId)

  const limit = clampLimit(options.limit)
  const where: Prisma.IngestionCandidateWhereInput = {
    batch: { crawlRunId }
  }

  if (filters.status) {
    where.status = filters.status
  }
  if (filters.recordKeyPrefix) {
    where.recordKey = { startsWith: filters.recordKeyPrefix }
  }
  if (options.cursor) {
    Object.assign(
      where,
      cursorWhereDesc('createdAt', decodeCursor(options.cursor))
    )
  }

  const candidates = await findManyCandidatesForRun(
    fastify.prisma,
    where,
    limit + 1
  )
  const { page, nextCursor } = pageFromRows(candidates, limit, (candidate) => ({
    sortValue: candidate.createdAt.toISOString(),
    id: candidate.id
  }))

  const items = page.map((candidate) => ({
    candidateId: candidate.id,
    batchId: candidate.batch.batchId,
    sequence: candidate.batch.sequence,
    recordKey: candidate.recordKey,
    sourceRecordId: candidate.sourceRecordId,
    sourceUrl: candidate.sourceUrl,
    observedAt: candidate.observedAt.toISOString(),
    status: candidate.status,
    errorCount: candidate.validationErrors.length,
    errors: mapValidationErrors(candidate.validationErrors)
  }))

  return { items, nextCursor }
}
