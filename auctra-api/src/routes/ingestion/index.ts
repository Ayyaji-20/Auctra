import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { requireIdempotencyKey } from '../../lib/idempotency'
import { parseIsoDate } from '../../shared/dates'
import { parseParamsOrThrow, parseQueryOrThrow } from '../../http/validate'
import { scraperPrincipalOut } from '../../lib/principal'
import { actorPrincipal, requireScraperPrincipal } from '../../http/actor'
import { sendSuccess } from '../../http/envelope'
import {
  requireIngestionRead,
  requireScraper,
  requireScraperConfigRead
} from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  batchIdParamSchema,
  crawlRunIdParamSchema,
  listIngestionCandidatesQuerySchema,
  listRunsQuerySchema,
  paginationQuerySchema
} from '../../schemas/shared'
import {
  assertBodyWithinLimit,
  parseBatchRequest,
  parseCompleteRunRequest,
  parseFailRunRequest,
  parseRunStartRequest,
  type EnvelopeResult
} from '../../modules/ingestion/contracts/v1'
import { throwEnvelopeFailure } from '../../modules/ingestion/ingestionErrors'
import { submitIngestionBatch } from '../../modules/ingestion/batch.service'
import {
  getBatchDetail,
  listBatchesForRun
} from '../../modules/ingestion/batchQuery.service'
import { listCandidatesForRun } from '../../modules/ingestion/candidateQuery.service'
import {
  completeCrawlRun,
  failCrawlRun
} from '../../modules/ingestion/crawlRunClose.service'
import { startCrawlRun } from '../../modules/ingestion/crawlRunStart.service'
import {
  getCrawlRunDetail,
  listCrawlRuns
} from '../../modules/ingestion/crawlRunQuery.service'
import assetRoutes from './assets'

//This is a helper function to get the request body in the correct format
function readScraperWrite<T>(
  request: FastifyRequest,
  parse: (body: unknown, bodyBytes: number) => EnvelopeResult<T>
): { idempotencyKey: string; data: T } {
  const idempotencyKey = requireIdempotencyKey(
    request.headers['idempotency-key']
  )
  const bodyBytes = Buffer.byteLength(
    JSON.stringify(request.body ?? {}),
    'utf8'
  )
  const bodyLimitError = assertBodyWithinLimit(bodyBytes)
  if (bodyLimitError) {
    throwEnvelopeFailure(bodyLimitError)
  }
  const parsed = parse(request.body, bodyBytes)
  if (!parsed.ok) {
    throwEnvelopeFailure(parsed)
  }
  return { idempotencyKey, data: parsed.data }
}

const ingestionRoutes: FastifyPluginAsync = async (fastify) => {
  await fastify.register(assetRoutes, { prefix: '/assets' })

  // Returns caller scraper's configuration and bound source
  fastify.get(
    '/me',
    { preHandler: requireScraperConfigRead() },
    async (request, reply) => {
      return sendSuccess(
        reply,
        scraperPrincipalOut(requireScraperPrincipal(request))
      )
    }
  )

  // Diagnostic route to verify scraper IngestionWrite permission
  fastify.post(
    '/me',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const body = (request.body ?? {}) as {
        sourceId?: string
        scraperId?: string
      }
      return sendSuccess(reply, {
        ...scraperPrincipalOut(requireScraperPrincipal(request)),
        ignoredPayload: {
          sourceId: body.sourceId ?? null,
          scraperId: body.scraperId ?? null
        }
      })
    }
  )

  // Lists crawl runs with optional filtering (status, source, scraper, dates)
  fastify.get(
    '/runs',
    { preHandler: requireIngestionRead() },
    async (request, reply) => {
      const query = parseQueryOrThrow(listRunsQuerySchema, request.query)

      const result = await listCrawlRuns(
        fastify,
        actorPrincipal(request),
        {
          sourceId: query.sourceId,
          scraperId: query.scraperId,
          status: query.status,
          startedAfter: query.startedAfter
            ? parseIsoDate(query.startedAfter, 'startedAfter')
            : undefined,
          startedBefore: query.startedBefore
            ? parseIsoDate(query.startedBefore, 'startedBefore')
            : undefined
        },
        { cursor: query.cursor, limit: query.limit }
      )

      return sendSuccess(reply, { items: result.items }, 200, {
        nextCursor: result.nextCursor
      })
    }
  )

  // Starts a new crawl run for the authenticated scraper
  fastify.post(
    '/runs',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const { idempotencyKey, data } = readScraperWrite(request, (body) =>
        parseRunStartRequest(body)
      )

      const result = await startCrawlRun(
        fastify,
        requireScraperPrincipal(request),
        idempotencyKey,
        data,
        request.body
      )
      return sendSuccess(reply, result.data, result.statusCode)
    }
  )

  // Returns details and reconciliation metrics for a specific crawl run
  fastify.get(
    '/runs/:crawlRunId',
    { preHandler: requireIngestionRead() },
    async (request, reply) => {
      const params = parseParamsOrThrow(crawlRunIdParamSchema, request.params, {
        message: 'Invalid crawl run id',
        code: 'INVALID_CRAWL_RUN_ID'
      })
      const principal = actorPrincipal(request)
      const run = await getCrawlRunDetail(fastify, principal, params.crawlRunId)
      return sendSuccess(reply, run)
    }
  )

  // Lists submitted batches for a crawl run
  fastify.get(
    '/runs/:crawlRunId/batches',
    { preHandler: requireIngestionRead() },
    async (request, reply) => {
      const params = parseParamsOrThrow(crawlRunIdParamSchema, request.params, {
        message: 'Invalid crawl run id',
        code: 'INVALID_CRAWL_RUN_ID'
      })
      const query = parseQueryOrThrow(paginationQuerySchema, request.query)

      const result = await listBatchesForRun(
        fastify,
        actorPrincipal(request),
        params.crawlRunId,
        { cursor: query.cursor, limit: query.limit }
      )

      return sendSuccess(reply, { items: result.items }, 200, {
        nextCursor: result.nextCursor
      })
    }
  )

  // Returns details and response summary for a specific batch
  fastify.get(
    '/runs/:crawlRunId/batches/:batchId',
    { preHandler: requireIngestionRead() },
    async (request, reply) => {
      const params = parseParamsOrThrow(batchIdParamSchema, request.params, {
        message: 'Invalid batch parameters',
        code: 'INVALID_BATCH_ID'
      })

      const batch = await getBatchDetail(
        fastify,
        actorPrincipal(request),
        params.crawlRunId,
        params.batchId
      )
      return sendSuccess(reply, batch)
    }
  )

  // Lists candidate property records ingested during a crawl run
  fastify.get(
    '/runs/:crawlRunId/candidates',
    { preHandler: requireIngestionRead() },
    async (request, reply) => {
      const params = parseParamsOrThrow(crawlRunIdParamSchema, request.params, {
        message: 'Invalid crawl run id',
        code: 'INVALID_CRAWL_RUN_ID'
      })
      const query = parseQueryOrThrow(
        listIngestionCandidatesQuerySchema,
        request.query
      )

      const result = await listCandidatesForRun(
        fastify,
        actorPrincipal(request),
        params.crawlRunId,
        {
          status: query.status,
          recordKeyPrefix: query.recordKey
        },
        { cursor: query.cursor, limit: query.limit }
      )

      return sendSuccess(reply, { items: result.items }, 200, {
        nextCursor: result.nextCursor
      })
    }
  )

  // Submits a batch of candidate property records for a crawl run
  fastify.post(
    '/runs/:crawlRunId/batches',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const params = parseParamsOrThrow(crawlRunIdParamSchema, request.params, {
        message: 'Invalid crawl run id',
        code: 'INVALID_CRAWL_RUN_ID'
      })
      const { idempotencyKey, data } = readScraperWrite(
        request,
        (body, bodyBytes) => parseBatchRequest(body, { bodyBytes })
      )

      const result = await submitIngestionBatch(
        fastify,
        requireScraperPrincipal(request),
        params.crawlRunId,
        idempotencyKey,
        data,
        request.body
      )
      return sendSuccess(reply, result.data, result.statusCode)
    }
  )

  // Completes a crawl run and finalizes ingestion counters
  fastify.post(
    '/runs/:crawlRunId/complete',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const params = parseParamsOrThrow(crawlRunIdParamSchema, request.params, {
        message: 'Invalid crawl run id',
        code: 'INVALID_CRAWL_RUN_ID'
      })
      const { idempotencyKey, data } = readScraperWrite(request, (body) =>
        parseCompleteRunRequest(body)
      )

      const result = await completeCrawlRun(
        fastify,
        requireScraperPrincipal(request),
        params.crawlRunId,
        idempotencyKey,
        data,
        request.body
      )
      return sendSuccess(reply, result.data, result.statusCode)
    }
  )

  // Marks a crawl run as failed with error details
  fastify.post(
    '/runs/:crawlRunId/fail',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const params = parseParamsOrThrow(crawlRunIdParamSchema, request.params, {
        message: 'Invalid crawl run id',
        code: 'INVALID_CRAWL_RUN_ID'
      })
      const { idempotencyKey, data } = readScraperWrite(request, (body) =>
        parseFailRunRequest(body)
      )

      const result = await failCrawlRun(
        fastify,
        requireScraperPrincipal(request),
        params.crawlRunId,
        idempotencyKey,
        data,
        request.body
      )
      return sendSuccess(reply, result.data, result.statusCode)
    }
  )
}

export default ingestionRoutes
