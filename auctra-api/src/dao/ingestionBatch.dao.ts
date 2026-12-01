import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export async function findIngestionBatchByCrawlRunAndBatchId(
  db: DbClient,
  crawlRunId: string,
  batchId: string
) {
  return db.ingestionBatch.findUnique({
    where: { crawlRunId_batchId: { crawlRunId, batchId } }
  })
}

export async function findIngestionBatchByCrawlRunAndSequence(
  db: DbClient,
  crawlRunId: string,
  sequence: number
) {
  return db.ingestionBatch.findUnique({
    where: { crawlRunId_sequence: { crawlRunId, sequence } }
  })
}

export async function createIngestionBatchWithCandidates(
  db: DbClient,
  data: {
    crawlRunId: string
    batchId: string
    sequence: number
    contractVersion: string
    requestHash: string
    recordCount: number
    validCount: number
    invalidCount: number
    responseBody: Prisma.InputJsonValue
    candidates: Prisma.IngestionCandidateCreateWithoutBatchInput[]
  }
) {
  return db.ingestionBatch.create({
    data: {
      crawlRunId: data.crawlRunId,
      batchId: data.batchId,
      sequence: data.sequence,
      contractVersion: data.contractVersion,
      requestHash: data.requestHash,
      recordCount: data.recordCount,
      validCount: data.validCount,
      invalidCount: data.invalidCount,
      responseBody: data.responseBody,
      candidates: { create: data.candidates }
    },
    include: { candidates: true }
  })
}

export async function findBatchCountStatsForRun(
  db: DbClient,
  crawlRunId: string
) {
  return db.ingestionBatch.findMany({
    where: { crawlRunId },
    select: {
      recordCount: true,
      validCount: true,
      invalidCount: true
    }
  })
}

export async function findManyIngestionBatches(
  db: DbClient,
  where: Prisma.IngestionBatchWhereInput,
  take: number
) {
  return db.ingestionBatch.findMany({
    where,
    orderBy: [{ sequence: 'desc' }, { id: 'desc' }],
    take
  })
}

export async function findIngestionBatchDetail(
  db: DbClient,
  crawlRunId: string,
  batchId: string
) {
  return db.ingestionBatch.findUnique({
    where: { crawlRunId_batchId: { crawlRunId, batchId } },
    include: {
      candidates: {
        select: {
          recordKey: true,
          status: true
        },
        orderBy: { recordKey: 'asc' }
      }
    }
  })
}
