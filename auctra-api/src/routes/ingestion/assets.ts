import type { FastifyPluginAsync } from 'fastify'
import { requireIdempotencyKey } from '../../lib/idempotency'
import { requireScraperPrincipal } from '../../http/actor'
import { parseRequestBodyOrThrow } from '../../http/validate'
import { sendSuccess } from '../../http/envelope'
import { requireScraper } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  completeIngestionAssetUpload,
  mintIngestionAssetUploadUrl
} from '../../modules/ingestion/ingestionAssetUpload.service'
import { lookupIngestionAssets } from '../../modules/ingestion/ingestionAssetLookup.service'
import {
  completeIngestionAssetUploadBodySchema,
  lookupIngestionAssetsBodySchema,
  mintIngestionAssetUploadUrlBodySchema
} from '../../schemas/ingestionAsset'

/** Endpoints for pre-signed S3 asset upload minting, completion verification, and deduplication lookup. */
const assetRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/uploadUrl',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const idempotencyKey = requireIdempotencyKey(
        request.headers['idempotency-key']
      )
      const body = parseRequestBodyOrThrow(
        mintIngestionAssetUploadUrlBodySchema,
        request.body
      )

      const result = await mintIngestionAssetUploadUrl(
        fastify,
        requireScraperPrincipal(request),
        idempotencyKey,
        body,
        request.body
      )

      return sendSuccess(reply, result.data, result.statusCode)
    }
  )

  fastify.post(
    '/complete',
    { preHandler: requireScraper(Permission.IngestionWrite) },
    async (request, reply) => {
      const idempotencyKey = requireIdempotencyKey(
        request.headers['idempotency-key']
      )
      const body = parseRequestBodyOrThrow(
        completeIngestionAssetUploadBodySchema,
        request.body
      )

      const result = await completeIngestionAssetUpload(
        fastify,
        requireScraperPrincipal(request),
        idempotencyKey,
        body,
        request.body
      )

      return sendSuccess(reply, result.data, result.statusCode)
    }
  )

  fastify.post(
    '/lookup',
    { preHandler: requireScraper(Permission.IngestionRead) },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        lookupIngestionAssetsBodySchema,
        request.body
      )

      const result = await lookupIngestionAssets(
        fastify,
        requireScraperPrincipal(request),
        body
      )

      return sendSuccess(reply, result.data, result.statusCode)
    }
  )
}

export default assetRoutes
