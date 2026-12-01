import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseQueryOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { archiveSourceListing } from '../../modules/operations/sourceListingArchive.service'
import { listOperationsSourceListings } from '../../modules/operations/sourceListingQuery.service'
import { requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import { archiveSourceListingBodySchema } from '../../schemas/sourceListingArchive'
import { listOperationsSourceListingsQuerySchema } from '../../schemas/sourceListing'
import { idParamSchema } from '../../schemas/shared'
import { sendSuccess } from '../../http/envelope'

const sourceListingRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/sourceListings',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const query = parseQueryOrThrow(
        listOperationsSourceListingsQuerySchema,
        request.query
      )

      const result = await listOperationsSourceListings(
        fastify,
        {
          status: query.status,
          sourceId: query.sourceId,
          staleSinceRunId: query.staleSinceRunId,
          city: query.city
        },
        { cursor: query.cursor, limit: query.limit }
      )

      return sendSuccess(
        reply,
        { items: result.items, total: result.total },
        200,
        { nextCursor: result.nextCursor, limit: result.limit }
      )
    }
  )

  fastify.patch(
    '/sourceListings/:id/archive',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid source listing id'
      })

      const body = parseRequestBodyOrThrow(
        archiveSourceListingBodySchema,
        request.body
      )

      const result = await archiveSourceListing(fastify, {
        sourceListingId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        version: body.version,
        reason: body.reason
      })

      return sendSuccess(reply, result, 200)
    }
  )
}

export default sourceListingRoutes
