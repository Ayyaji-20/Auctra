import { registerCatalogueWorkflowRoutes } from './catalogueWorkflow'
import { getCatalogueWorkflowSummary } from '../../modules/operations/catalogue/catalogueWorkflow.service'
import type { FastifyPluginAsync } from 'fastify'
import { canSeeReviewWork, hasPermission } from '../../lib/authorization'
import { actorPrincipal } from '../../http/actor'
import { parseParamsOrThrow, parseQueryOrThrow } from '../../http/validate'
import { Permission } from '../../modules/access/permissions'
import {
  forbidUnless,
  requireAnyPermission,
  requireHumanAuth,
  requirePermission
} from '../../http/guards'
import {
  getCatalogueAuction,
  getCatalogueProperty,
  listWaitingPropertyUpdates
} from '../../modules/operations/catalogue/catalogueQuery.service'
import { paginationQuerySchema } from '../../schemas/shared'
import { cataloguePublicIdParamSchema } from '../../schemas/catalogue'
import { sendSuccess } from '../../http/envelope'

const catalogueRoutes: FastifyPluginAsync = async (fastify) => {
  registerCatalogueWorkflowRoutes(fastify)
  // Tab counts for the workflow lists (the `workflow` query flag is no longer needed).
  fastify.get(
    '/properties/summary',
    {
      preHandler: requireAnyPermission([
        Permission.CatalogueRead,
        Permission.PropertyPublish
      ])
    },
    async (request, reply) => {
      const includeReviews = canSeeReviewWork(actorPrincipal(request))
      return sendSuccess(
        reply,
        await getCatalogueWorkflowSummary(
          fastify.elasticsearch,
          'PROPERTY',
          {},
          includeReviews
        )
      )
    }
  )

  fastify.get(
    '/properties/waiting-updates',
    {
      preHandler: requireAnyPermission([
        Permission.CatalogueRead,
        Permission.PropertyPublish
      ])
    },
    async (request, reply) => {
      const query = parseQueryOrThrow(paginationQuerySchema, request.query)
      const result = await listWaitingPropertyUpdates(fastify, {
        cursor: query.cursor,
        limit: query.limit
      })
      return sendSuccess(
        reply,
        { items: result.data, total: result.total },
        200,
        { nextCursor: result.nextCursor, limit: result.limit }
      )
    }
  )

  fastify.get(
    '/properties/:publicId',
    { preHandler: requireHumanAuth() },
    async (request, reply) => {
      const principal = actorPrincipal(request)
      const canRead = hasPermission(principal, Permission.CatalogueRead)
      forbidUnless(
        canRead || hasPermission(principal, Permission.PropertyPublish)
      )
      const params = parseParamsOrThrow(
        cataloguePublicIdParamSchema,
        request.params
      )
      const property = await getCatalogueProperty(fastify, params.publicId)
      forbidUnless(canRead || property.publishingStatus !== null)
      return sendSuccess(reply, property)
    }
  )

  fastify.get(
    '/auctions/summary',
    { preHandler: requirePermission(Permission.CatalogueRead) },
    async (request, reply) => {
      const includeReviews = canSeeReviewWork(actorPrincipal(request))
      return sendSuccess(
        reply,
        await getCatalogueWorkflowSummary(
          fastify.elasticsearch,
          'AUCTION',
          {},
          includeReviews
        )
      )
    }
  )

  fastify.get(
    '/auctions/:publicId',
    { preHandler: requirePermission(Permission.CatalogueRead) },
    async (request, reply) => {
      const params = parseParamsOrThrow(
        cataloguePublicIdParamSchema,
        request.params
      )
      const auction = await getCatalogueAuction(fastify, params.publicId)
      return sendSuccess(reply, auction)
    }
  )
}

export default catalogueRoutes
