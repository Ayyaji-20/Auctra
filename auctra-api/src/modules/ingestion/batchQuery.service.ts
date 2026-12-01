import type { FastifyInstance } from 'fastify'
import type { CandidateStatus, Prisma } from '@prisma/client'
import {
  findIngestionBatchDetail,
  findManyIngestionBatches
} from '../../dao/ingestionBatch.dao'
import { AppError, NotFoundError } from '../../http/errors'
import {
  clampLimit,
  cursorWhereSequenceDesc,
  decodeCursor,
  pageFromRows
} from '../../http/pagination'
import type { Principal } from '../../lib/principal'
import type {
  BatchDetailOut,
  BatchListItemOut,
  PaginatedItems
} from '../../interfaces/ingestionQuery.interface'
import { parseBatchResponseBody } from './contracts/v1/batch'
import { assertCrawlRunAccessible } from './crawlRunQuery.service'

function toBatchListItem(batch: {
  batchId: string
  sequence: number
  recordCount: number
  validCount: number
  invalidCount: number
  createdAt: Date
}): BatchListItemOut {
  return {
    batchId: batch.batchId,
    sequence: batch.sequence,
    recordCount: batch.recordCount,
    validCount: batch.validCount,
    invalidCount: batch.invalidCount,
    createdAt: batch.createdAt.toISOString()
  }
}

function parseStoredBatchDetailResponse(body: unknown) {
  try {
    return parseBatchResponseBody(body)
  } catch {
    throw new AppError(
      500,
      'BATCH_RESPONSE_CORRUPT',
      'Stored batch response is invalid'
    )
  }
}

// Lists submitted batches for a crawl run
export async function listBatchesForRun(
  fastify: FastifyInstance,
  principal: Principal,
  crawlRunId: string,
  options: { cursor?: string; limit?: number }
): Promise<PaginatedItems<BatchListItemOut>> {
  await assertCrawlRunAccessible(fastify, principal, crawlRunId)

  const limit = clampLimit(options.limit)
  const where: Prisma.IngestionBatchWhereInput = {
    crawlRunId,
    ...(options.cursor
      ? cursorWhereSequenceDesc(decodeCursor(options.cursor))
      : {})
  }

  const batches = await findManyIngestionBatches(
    fastify.prisma,
    where,
    limit + 1
  )
  const { page, nextCursor } = pageFromRows(batches, limit, (batch) => ({
    sortValue: String(batch.sequence),
    id: batch.id
  }))

  return { items: page.map(toBatchListItem), nextCursor }
}

export async function getBatchDetail(
  fastify: FastifyInstance,
  principal: Principal,
  crawlRunId: string,
  batchId: string
): Promise<BatchDetailOut> {
  await assertCrawlRunAccessible(fastify, principal, crawlRunId)

  const batch = await findIngestionBatchDetail(
    fastify.prisma,
    crawlRunId,
    batchId
  )

  if (!batch) {
    throw new NotFoundError('Ingestion batch not found', 'BATCH_NOT_FOUND')
  }

  const accepted = parseStoredBatchDetailResponse(batch.responseBody)
  const workflowByRecordKey = new Map<string, CandidateStatus>(
    batch.candidates.map((candidate) => [candidate.recordKey, candidate.status])
  )

  return {
    ...toBatchListItem(batch),
    results: accepted.results.map((outcome) => ({
      recordKey: outcome.recordKey,
      status: outcome.status,
      errors: outcome.errors,
      workflowStatus:
        workflowByRecordKey.get(outcome.recordKey) ?? outcome.status
    }))
  }
}
