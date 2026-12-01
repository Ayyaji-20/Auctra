import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import type { DbClient } from '../../infra/db'
import {
  createCrawlRun,
  findCrawlRunByScraperAndClientRunId
} from '../../dao/crawlRun.dao'
import { findScraperSourceBinding } from '../../dao/scraper.dao'
import { canonicalRequestHash } from '../../shared/canonicalHash'
import {
  ConflictError,
  ForbiddenError,
  identicalRequestInProgressError
} from '../../http/errors'
import { INGESTION_RUN_START_ENDPOINT } from '../../lib/idempotency'
import type { ScraperPrincipal } from '../../lib/principal'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import type { StartCrawlRunResult } from '../../interfaces/crawlRun.interface'
import {
  runStartResponseDataSchema,
  type RunStartRequest
} from './contracts/v1/runStart'
import {
  beginInProgressIdempotency,
  checkIdempotencyKey,
  completeClaimedIdempotency,
  findCompletedReplay,
  persistCompletedIdempotency,
  recordReplayResponse,
  type IdempotencyRequest
} from './idempotencyRecord.service'
import { assertRunMatchesRequest, toRunStartOut } from './crawlRunLifecycle'

/**
 * POST /ingestion/runs
 * 1. Same idempotency key already answered → replay it.
 * 2. Same clientRunId already exists → resume that run (200).
 * 3. Otherwise create the run in a transaction (201).
 * A unique-constraint race with a parallel identical request is recovered after the fact.
 */
export async function startCrawlRun(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  idempotencyKey: string,
  request: RunStartRequest,
  rawBody: unknown
): Promise<StartCrawlRunResult> {
  const { scraperId, sourceId } = principal
  const idempotency: IdempotencyRequest = {
    scraperId,
    endpointKey: INGESTION_RUN_START_ENDPOINT,
    idempotencyKey,
    requestHash: canonicalRequestHash(rawBody)
  }

  const replay = await checkIdempotencyKey(
    fastify.prisma,
    idempotency,
    runStartResponseDataSchema
  )
  if (replay) {
    const replayRun = await findCrawlRunByScraperAndClientRunId(
      fastify.prisma,
      scraperId,
      request.clientRunId
    )
    // The stored response is a snapshot; report the run's current progress.
    if (replayRun && replayRun.id === replay.crawlRunId) {
      return {
        data: { ...replay, lastAcceptedSequence: replayRun.lastSequence },
        statusCode: 200
      }
    }
    return { data: replay, statusCode: 200 }
  }

  const existingRun = await findCrawlRunByScraperAndClientRunId(
    fastify.prisma,
    scraperId,
    request.clientRunId
  )
  if (existingRun) {
    assertRunMatchesRequest(existingRun, request)
    return recordReplayResponse(
      fastify.prisma,
      idempotency,
      toRunStartOut(existingRun)
    )
  }

  try {
    const result = await fastify.prisma.$transaction((tx) =>
      persistCrawlRunStart(tx, sourceId, request, idempotency)
    )

    fastify.log.info(
      {
        scraperId,
        sourceId,
        crawlRunId: result.data.crawlRunId,
        clientRunId: result.data.clientRunId,
        action: 'CRAWL_RUN_STARTED'
      },
      'crawl run started'
    )

    return result
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ForbiddenError) {
      throw error
    }
    if (isPrismaUniqueConstraintError(error)) {
      return recoverConcurrentStart(fastify, request, idempotency)
    }
    throw error
  }
}

/** Runs inside the transaction: re-checks everything, then creates the run and claims the key. */
async function persistCrawlRunStart(
  tx: DbClient,
  sourceId: string,
  request: RunStartRequest,
  idempotency: IdempotencyRequest
): Promise<StartCrawlRunResult> {
  const { scraperId } = idempotency

  await assertScraperSourceBinding(tx, scraperId, sourceId)

  const replay = await checkIdempotencyKey(
    tx,
    idempotency,
    runStartResponseDataSchema
  )
  if (replay) {
    return { data: replay, statusCode: 200 }
  }

  const existingRun = await findCrawlRunByScraperAndClientRunId(
    tx,
    scraperId,
    request.clientRunId
  )
  if (existingRun) {
    assertRunMatchesRequest(existingRun, request)
    const response = toRunStartOut(existingRun)
    await persistCompletedIdempotency(tx, idempotency, response, 200)
    return { data: response, statusCode: 200 }
  }

  const claimed = await beginInProgressIdempotency(tx, idempotency)

  const run = await createCrawlRun(tx, {
    scraperId,
    sourceId,
    clientRunId: request.clientRunId,
    contractVersion: request.contractVersion,
    scraperVersion: request.scraperVersion,
    runMode: request.mode,
    scope: request.scope as Prisma.InputJsonValue,
    startedAt: new Date(request.startedAt)
  })

  const response = toRunStartOut(run)
  await completeClaimedIdempotency(tx, claimed, response, 201)
  return { data: response, statusCode: 201 }
}

async function assertScraperSourceBinding(
  tx: DbClient,
  scraperId: string,
  sourceId: string
) {
  const scraper = await findScraperSourceBinding(tx, scraperId)
  if (!scraper || scraper.sourceId !== sourceId) {
    throw new ForbiddenError('Source not allowed', 'SOURCE_NOT_ALLOWED')
  }
  if (scraper.status !== 'ACTIVE') {
    throw new ForbiddenError('Scraper is disabled', 'SCRAPER_DISABLED')
  }
}

/** A parallel identical start won the race: answer with its result (no polling, unlike close/batch). */
async function recoverConcurrentStart(
  fastify: FastifyInstance,
  request: RunStartRequest,
  idempotency: IdempotencyRequest
): Promise<StartCrawlRunResult> {
  const replay = await findCompletedReplay(
    fastify.prisma,
    idempotency,
    runStartResponseDataSchema
  )
  if (replay) {
    return { data: replay, statusCode: 200 }
  }

  const run = await findCrawlRunByScraperAndClientRunId(
    fastify.prisma,
    idempotency.scraperId,
    request.clientRunId
  )
  if (!run) {
    throw identicalRequestInProgressError()
  }
  assertRunMatchesRequest(run, request)
  return recordReplayResponse(fastify.prisma, idempotency, toRunStartOut(run))
}
