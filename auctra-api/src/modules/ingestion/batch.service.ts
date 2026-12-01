import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import {
  findCrawlRunByIdAndScraper,
  updateOpenCrawlRunByVersion
} from '../../dao/crawlRun.dao'
import {
  createIngestionBatchWithCandidates,
  findIngestionBatchByCrawlRunAndBatchId,
  findIngestionBatchByCrawlRunAndSequence
} from '../../dao/ingestionBatch.dao'
import { canonicalRequestHash } from '../../shared/canonicalHash'
import { ConflictError, NotFoundError } from '../../http/errors'
import { INGESTION_BATCH_SUBMIT_ENDPOINT } from '../../lib/idempotency'
import type { ScraperPrincipal } from '../../lib/principal'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import type { SubmitBatchResult } from '../../interfaces/ingestionBatch.interface'
import {
  batchResponseDataSchema,
  buildBatchResponseData,
  type BatchResponseData,
  type ParsedBatchRequest
} from './contracts/v1/batch'
import { resolveAssetClass } from './contracts/v1/common'
import type { RecordValidationResult } from './contracts/v1/errors'
import { buildNormalizedDataFromRecord } from './contracts/v1/normalizedData'
import type { IngestionRecord } from './contracts/v1/record'
import {
  beginInProgressIdempotency,
  checkIdempotencyKey,
  completeClaimedIdempotency,
  findCompletedReplay,
  parseStoredResponse,
  persistCompletedIdempotency,
  recordReplayResponse,
  waitForConcurrentRequest,
  type IdempotencyRequest
} from './idempotencyRecord.service'
import { driveUnobservedBatchObservations } from './observationCoordinator.service'
import { isOpenRun, lockCrawlRunMutation } from './crawlRunLifecycle'
import { applyIngestionAssetReferenceValidation } from './ingestionAssetReferenceValidation.service'

type BatchContext = {
  crawlRunId: string
  idempotency: IdempotencyRequest
}

/**
 * POST /ingestion/runs/:id/batches
 * 1. Same idempotency key already answered → replay it.
 * 2. Same batch already stored (by batchId or sequence) → resume it (200).
 * 3. Sequence must be lastSequence + 1, then accept (201).
 * Observations (listing match → review case) run after commit, outside the batch transaction.
 */
export async function submitIngestionBatch(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  crawlRunId: string,
  idempotencyKey: string,
  request: ParsedBatchRequest,
  rawBody: unknown
): Promise<SubmitBatchResult> {
  const context: BatchContext = {
    crawlRunId,
    idempotency: {
      scraperId: principal.scraperId,
      endpointKey: INGESTION_BATCH_SUBMIT_ENDPOINT,
      idempotencyKey,
      requestHash: canonicalRequestHash(rawBody)
    }
  }

  const run = await findCrawlRunByIdAndScraper(
    fastify.prisma,
    crawlRunId,
    principal.scraperId
  )
  if (!run) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }
  if (!isOpenRun(run)) {
    throw new ConflictError('Crawl run is closed', 'RUN_CLOSED')
  }

  const replay = await checkIdempotencyKey(
    fastify.prisma,
    context.idempotency,
    batchResponseDataSchema
  )
  if (replay) {
    // A crash after commit can leave observations undone; replays finish them.
    await driveObservations(fastify, context, request.batchId)
    return { data: replay, statusCode: 200 }
  }

  const storedBatch = await findReplayableBatch(fastify, context, request)
  if (storedBatch) {
    return resumeStoredBatch(fastify, storedBatch, context)
  }

  if (request.sequence !== run.lastSequence + 1) {
    // Re-check: a parallel request may have stored this batch meanwhile.
    const racedBatch = await findReplayableBatch(fastify, context, request)
    if (racedBatch) {
      return resumeStoredBatch(fastify, racedBatch, context)
    }
    throw new ConflictError(
      'Batch sequence must equal last accepted sequence plus one',
      'BATCH_SEQUENCE_CONFLICT'
    )
  }

  return acceptBatch(fastify, principal.sourceId, request, context)
}

/** Validates asset references, then stores the batch; recovers from a parallel identical submit. */
async function acceptBatch(
  fastify: FastifyInstance,
  sourceId: string,
  request: ParsedBatchRequest,
  context: BatchContext
): Promise<SubmitBatchResult> {
  const recordResults = await applyIngestionAssetReferenceValidation(
    fastify.prisma,
    {
      sourceId,
      parsedRecords: request.parsedRecords,
      recordResults: request.recordResults
    }
  )
  const accepted = { ...request, recordResults }

  const response = buildBatchResponseData({
    crawlRunId: context.crawlRunId,
    batchId: request.batchId,
    sequence: request.sequence,
    records: request.records,
    recordResults
  })

  try {
    const result = await fastify.prisma.$transaction((tx) =>
      persistBatch(tx, accepted, response, context)
    )

    await driveObservations(fastify, context, request.batchId)

    fastify.log.info(
      {
        scraperId: context.idempotency.scraperId,
        crawlRunId: context.crawlRunId,
        batchId: request.batchId,
        sequence: request.sequence,
        recordCount: response.recordCount,
        action: 'INGESTION_BATCH_ACCEPTED'
      },
      'ingestion batch accepted'
    )

    return result
  } catch (error) {
    if (error instanceof ConflictError || error instanceof NotFoundError) {
      throw error
    }
    if (isPrismaUniqueConstraintError(error)) {
      return recoverConcurrentBatch(fastify, request, context)
    }
    throw error
  }
}

/** Runs inside the transaction with the run row locked: insert batch + candidates, bump run counters. */
async function persistBatch(
  tx: Prisma.TransactionClient,
  request: ParsedBatchRequest,
  response: BatchResponseData,
  context: BatchContext
): Promise<SubmitBatchResult> {
  const { crawlRunId, idempotency } = context
  const { scraperId, requestHash } = idempotency

  await lockCrawlRunMutation(tx, crawlRunId)
  const lockedRun = await findCrawlRunByIdAndScraper(tx, crawlRunId, scraperId)
  if (!lockedRun) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }
  if (!isOpenRun(lockedRun)) {
    throw new ConflictError('Crawl run is closed', 'RUN_CLOSED')
  }
  if (request.sequence !== lockedRun.lastSequence + 1) {
    const racedBatch = await findIngestionBatchByCrawlRunAndBatchId(
      tx,
      crawlRunId,
      request.batchId
    )
    if (racedBatch?.requestHash === requestHash) {
      const data = parseStoredResponse(
        batchResponseDataSchema,
        racedBatch.responseBody
      )
      await persistCompletedIdempotency(tx, idempotency, data, 200)
      return { data, statusCode: 200 }
    }
    throw new ConflictError(
      'Batch sequence must equal last accepted sequence plus one',
      'BATCH_SEQUENCE_CONFLICT'
    )
  }

  const claimed = await beginInProgressIdempotency(tx, idempotency)

  await createIngestionBatchWithCandidates(tx, {
    crawlRunId,
    batchId: request.batchId,
    sequence: request.sequence,
    contractVersion: request.contractVersion,
    requestHash,
    recordCount: response.recordCount,
    validCount: response.validCount,
    invalidCount: response.invalidCount,
    responseBody: response,
    candidates: request.records.map((raw, index) =>
      candidateCreateInput(
        raw,
        request.parsedRecords[index] ?? null,
        request.recordResults[index]!
      )
    )
  })

  const runUpdated = await updateOpenCrawlRunByVersion(tx, {
    id: crawlRunId,
    scraperId,
    version: lockedRun.version,
    data: {
      status: 'RECEIVING',
      lastSequence: request.sequence,
      receivedCount: { increment: response.recordCount },
      validCount: { increment: response.validCount },
      invalidCount: { increment: response.invalidCount },
      lastBatchAt: new Date(),
      version: { increment: 1 }
    }
  })
  if (runUpdated.count !== 1) {
    throw new ConflictError(
      'Crawl run changed during batch submission',
      'RUN_STATE_CONFLICT'
    )
  }

  await completeClaimedIdempotency(tx, claimed, response, 201)
  return { data: response, statusCode: 201 }
}

/**
 * Finds a batch already stored for this run by batchId or sequence.
 * Same content → it is a retry; different content → the id/sequence was reused.
 */
async function findReplayableBatch(
  fastify: FastifyInstance,
  context: BatchContext,
  request: ParsedBatchRequest
) {
  const { crawlRunId, idempotency } = context
  const byBatchId = await findIngestionBatchByCrawlRunAndBatchId(
    fastify.prisma,
    crawlRunId,
    request.batchId
  )
  if (byBatchId) {
    if (byBatchId.requestHash !== idempotency.requestHash) {
      throw new ConflictError(
        'Batch id was already used with different batch content',
        'BATCH_ID_REUSED'
      )
    }
    return byBatchId
  }

  const bySequence = await findIngestionBatchByCrawlRunAndSequence(
    fastify.prisma,
    crawlRunId,
    request.sequence
  )
  if (bySequence) {
    if (bySequence.requestHash !== idempotency.requestHash) {
      throw new ConflictError(
        'Batch sequence was already used with different batch content',
        'BATCH_SEQUENCE_CONFLICT'
      )
    }
    return bySequence
  }

  return null
}

/** Answers a retry with the stored response and finishes any pending observations. */
async function resumeStoredBatch(
  fastify: FastifyInstance,
  storedBatch: { batchId: string; responseBody: Prisma.JsonValue },
  context: BatchContext
): Promise<SubmitBatchResult> {
  const result = await recordReplayResponse(
    fastify.prisma,
    context.idempotency,
    parseStoredResponse(batchResponseDataSchema, storedBatch.responseBody)
  )
  await driveObservations(fastify, context, storedBatch.batchId)
  return result
}

/** A parallel identical submit won the race: wait for its result. */
async function recoverConcurrentBatch(
  fastify: FastifyInstance,
  request: ParsedBatchRequest,
  context: BatchContext
): Promise<SubmitBatchResult> {
  return waitForConcurrentRequest<SubmitBatchResult>(async () => {
    const replay = await findCompletedReplay(
      fastify.prisma,
      context.idempotency,
      batchResponseDataSchema
    )
    if (replay) {
      await driveObservations(fastify, context, request.batchId)
      return { data: replay, statusCode: 200 }
    }

    const stored = await findReplayableBatch(fastify, context, request)
    return stored ? resumeStoredBatch(fastify, stored, context) : null
  })
}

function driveObservations(
  fastify: FastifyInstance,
  context: BatchContext,
  batchId: string
): Promise<void> {
  return driveUnobservedBatchObservations(fastify, {
    crawlRunId: context.crawlRunId,
    batchId,
    scraperId: context.idempotency.scraperId,
    idempotencyKey: context.idempotency.idempotencyKey
  })
}

/** One row of the batch → one ingestion candidate. Invalid rows are kept with their errors. */
function candidateCreateInput(
  raw: unknown,
  record: IngestionRecord | null,
  result: RecordValidationResult
): Prisma.IngestionCandidateCreateWithoutBatchInput {
  return {
    recordKey: record?.recordKey ?? rawRecordKey(raw),
    sourceRecordId: record?.sourceRecordId ?? null,
    sourceUrl: record?.sourceUrl ?? 'https://invalid.local/unknown',
    observedAt: record ? new Date(record.observedAt) : new Date(),
    assetClass: record ? resolveAssetClass(record.assetClass) : 'PROPERTY',
    status: result.status === 'VALID' ? 'VALID' : 'INVALID',
    rawData: raw as Prisma.InputJsonValue,
    normalizedData: record ? buildNormalizedDataFromRecord(record) : {},
    identityHash: record?.hashes.listingHash ?? null,
    fallbackIdentityHash:
      record?.identity.strategy === 'FINGERPRINT'
        ? (record.identity.fallbackFingerprint ?? null)
        : null,
    contentHash: record?.hashes.auctionHash ?? null,
    validationErrors:
      result.status === 'INVALID'
        ? {
            create: result.errors.map((error) => ({
              fieldPath: error.path,
              code: error.code,
              message: error.message
            }))
          }
        : undefined
  }
}

function rawRecordKey(raw: unknown): string {
  if (typeof raw === 'object' && raw !== null && 'recordKey' in raw) {
    const { recordKey } = raw as { recordKey?: unknown }
    if (typeof recordKey === 'string') {
      return recordKey
    }
  }
  return 'unknown'
}
