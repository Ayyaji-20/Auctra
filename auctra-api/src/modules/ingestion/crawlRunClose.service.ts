import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import {
  findCrawlRunByIdAndScraper,
  findCrawlRunByIdOrThrow,
  updateOpenCrawlRunByVersion
} from '../../dao/crawlRun.dao'
import {
  findScraperScheduleInterval,
  updateScraperNextRunAt
} from '../../dao/scraper.dao'
import { canonicalRequestHash } from '../../shared/canonicalHash'
import { ConflictError, NotFoundError } from '../../http/errors'
import {
  INGESTION_RUN_COMPLETE_ENDPOINT,
  INGESTION_RUN_FAIL_ENDPOINT
} from '../../lib/idempotency'
import type { ScraperPrincipal } from '../../lib/principal'
import { failedRunRetrySeconds } from '../../lib/crawlSchedule'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import type {
  CloseCrawlRunResult,
  CrawlRunRecord
} from '../../interfaces/crawlRun.interface'
import { evaluateStaleListingsForCompleteRun } from '../catalogue/completeRunStaleEvaluation.service'
import type { CompleteRunRequest } from './contracts/v1/complete'
import type { FailRunRequest } from './contracts/v1/fail'
import { crawlRunCloseResponseDataSchema } from './contracts/v1/runStatus'
import {
  beginInProgressIdempotency,
  checkIdempotencyKey,
  completeClaimedIdempotency,
  findCompletedReplay,
  persistCompletedIdempotency,
  recordReplayResponse,
  waitForConcurrentRequest,
  type IdempotencyRequest
} from './idempotencyRecord.service'
import {
  assertCompleteCounts,
  assertCompleteCoverageReconciles,
  assertCompletenessAllowed,
  assertFailSequence,
  assertTerminalCloseCompatible,
  completeMatchesTerminal,
  failMatchesTerminal,
  isOpenRun,
  lockCrawlRunMutation,
  shouldEvaluateStaleOnComplete,
  toStatusOut
} from './crawlRunLifecycle'

/** What differs between completing and failing a run; the close flow itself is shared. */
type CloseSpec = {
  closeKind: 'complete' | 'fail'
  /** True when the run is already closed exactly as this request asks (safe retry). */
  matchesTerminal: (run: CrawlRunRecord) => boolean
  validateOpenRun: (run: CrawlRunRecord) => void
  buildUpdate: (run: CrawlRunRecord) => Prisma.CrawlRunUpdateInput
  logAction: string
  afterClose?: (
    tx: Prisma.TransactionClient,
    updated: CrawlRunRecord
  ) => Promise<void>
}

type CloseRequest = {
  crawlRunId: string
  idempotency: IdempotencyRequest
}

export async function completeCrawlRun(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  crawlRunId: string,
  idempotencyKey: string,
  request: CompleteRunRequest,
  rawBody: unknown
): Promise<CloseCrawlRunResult> {
  const endedAt = new Date(request.endedAt)
  return closeCrawlRun(
    fastify,
    {
      crawlRunId,
      idempotency: {
        scraperId: principal.scraperId,
        endpointKey: INGESTION_RUN_COMPLETE_ENDPOINT,
        idempotencyKey,
        requestHash: canonicalRequestHash(rawBody)
      }
    },
    {
      closeKind: 'complete',
      matchesTerminal: (run) => completeMatchesTerminal(run, request),
      validateOpenRun: (run) => {
        assertCompleteCounts(run, request)
        assertCompletenessAllowed(run, request.isComplete)
        assertCompleteCoverageReconciles(request)
      },
      buildUpdate: () => ({
        status: 'COMPLETED',
        endedAt,
        isComplete: request.isComplete,
        discoveredCount: request.discoveredCount,
        locallyRejectedCount: request.locallyRejectedCount
      }),
      logAction: 'CRAWL_RUN_COMPLETED',
      afterClose: async (tx, updated) => {
        await advanceScraperSchedule(tx, principal.scraperId, endedAt)
        if (updated.isComplete && updated.discoveredCount === 0) {
          fastify.log.warn(
            { crawlRunId, scraperId: principal.scraperId },
            'complete run discovered no listings; stale evaluation skipped'
          )
        }
        if (shouldEvaluateStaleOnComplete(updated)) {
          await evaluateStaleListingsForCompleteRun(tx, {
            run: updated,
            scraperId: principal.scraperId
          })
        }
      }
    }
  )
}

export async function failCrawlRun(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  crawlRunId: string,
  idempotencyKey: string,
  request: FailRunRequest,
  rawBody: unknown
): Promise<CloseCrawlRunResult> {
  return closeCrawlRun(
    fastify,
    {
      crawlRunId,
      idempotency: {
        scraperId: principal.scraperId,
        endpointKey: INGESTION_RUN_FAIL_ENDPOINT,
        idempotencyKey,
        requestHash: canonicalRequestHash(rawBody)
      }
    },
    {
      closeKind: 'fail',
      matchesTerminal: (run) => failMatchesTerminal(run, request),
      validateOpenRun: (run) => assertFailSequence(run, request),
      buildUpdate: () => ({
        status: 'FAILED',
        endedAt: new Date(request.endedAt),
        failureCode: request.error.code,
        failureSummary: request.error.message
      }),
      logAction: 'CRAWL_RUN_FAILED',
      afterClose: async (tx) => {
        await advanceScraperSchedule(
          tx,
          principal.scraperId,
          new Date(request.endedAt),
          failedRunRetrySeconds
        )
      }
    }
  )
}

/**
 * 1. Same idempotency key already answered → replay it.
 * 2. Run already closed the same way → record and replay (200).
 * 3. Otherwise lock the run and close it in a transaction.
 * A unique-constraint race with a parallel identical close is resolved by polling.
 */
async function closeCrawlRun(
  fastify: FastifyInstance,
  close: CloseRequest,
  spec: CloseSpec
): Promise<CloseCrawlRunResult> {
  const { crawlRunId, idempotency } = close
  const { scraperId } = idempotency

  const run = await findCrawlRunByIdAndScraper(
    fastify.prisma,
    crawlRunId,
    scraperId
  )
  if (!run) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }

  const replay = await checkIdempotencyKey(
    fastify.prisma,
    idempotency,
    crawlRunCloseResponseDataSchema
  )
  if (replay) {
    return { data: replay, statusCode: 200 }
  }

  if (!isOpenRun(run)) {
    if (spec.matchesTerminal(run)) {
      return recordReplayResponse(fastify.prisma, idempotency, toStatusOut(run))
    }
    assertTerminalCloseCompatible(run, spec.closeKind)
    throw new ConflictError(
      'Crawl run close state conflict',
      'RUN_STATE_CONFLICT'
    )
  }

  try {
    const result = await fastify.prisma.$transaction((tx) =>
      persistCrawlRunClose(tx, close, spec)
    )

    fastify.log.info(
      {
        scraperId,
        crawlRunId,
        status: result.data.status,
        action: spec.logAction
      },
      'crawl run closed'
    )

    return result
  } catch (error) {
    if (error instanceof ConflictError || error instanceof NotFoundError) {
      throw error
    }
    if (isPrismaUniqueConstraintError(error)) {
      return recoverConcurrentClose(fastify, close, spec)
    }
    throw error
  }
}

/** Runs inside the transaction with the run row locked. */
async function persistCrawlRunClose(
  tx: Prisma.TransactionClient,
  close: CloseRequest,
  spec: CloseSpec
): Promise<CloseCrawlRunResult> {
  const { crawlRunId, idempotency } = close
  const { scraperId } = idempotency

  await lockCrawlRunMutation(tx, crawlRunId)
  const lockedRun = await findCrawlRunByIdAndScraper(tx, crawlRunId, scraperId)
  if (!lockedRun) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }

  if (!isOpenRun(lockedRun)) {
    if (spec.matchesTerminal(lockedRun)) {
      const response = toStatusOut(lockedRun)
      await persistCompletedIdempotency(tx, idempotency, response, 200)
      return { data: response, statusCode: 200 }
    }
    assertTerminalCloseCompatible(lockedRun, spec.closeKind)
    throw new ConflictError(
      'Crawl run close state conflict',
      'RUN_STATE_CONFLICT'
    )
  }

  spec.validateOpenRun(lockedRun)

  const claimed = await beginInProgressIdempotency(tx, idempotency)

  const runUpdated = await updateOpenCrawlRunByVersion(tx, {
    id: crawlRunId,
    scraperId,
    version: lockedRun.version,
    data: {
      ...spec.buildUpdate(lockedRun),
      version: { increment: 1 }
    }
  })
  if (runUpdated.count !== 1) {
    throw new ConflictError(
      'Crawl run close state conflict',
      'RUN_STATE_CONFLICT'
    )
  }
  const updated = await findCrawlRunByIdOrThrow(tx, crawlRunId)

  if (spec.afterClose) {
    await spec.afterClose(tx, updated)
  }

  const response = toStatusOut(updated)
  await completeClaimedIdempotency(tx, claimed, response, 200)

  return { data: response, statusCode: 200 }
}

async function recoverConcurrentClose(
  fastify: FastifyInstance,
  close: CloseRequest,
  spec: CloseSpec
): Promise<CloseCrawlRunResult> {
  const { crawlRunId, idempotency } = close
  return waitForConcurrentRequest<CloseCrawlRunResult>(async () => {
    const replay = await findCompletedReplay(
      fastify.prisma,
      idempotency,
      crawlRunCloseResponseDataSchema
    )
    if (replay) {
      return { data: replay, statusCode: 200 }
    }

    const run = await findCrawlRunByIdAndScraper(
      fastify.prisma,
      crawlRunId,
      idempotency.scraperId
    )
    if (run && spec.matchesTerminal(run)) {
      return recordReplayResponse(fastify.prisma, idempotency, toStatusOut(run))
    }
    return null
  })
}

async function advanceScraperSchedule(
  tx: Prisma.TransactionClient,
  scraperId: string,
  endedAt: Date,
  delaySeconds: (intervalSeconds: number) => number = (interval) => interval
): Promise<void> {
  const scraper = await findScraperScheduleInterval(tx, scraperId)
  const seconds = delaySeconds(scraper.scheduleIntervalSeconds)
  await updateScraperNextRunAt(
    tx,
    scraperId,
    new Date(endedAt.getTime() + seconds * 1000)
  )
}
