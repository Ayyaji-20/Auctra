import type { FastifyInstance } from 'fastify'
import { canSeeReviewWork } from '../../lib/authorization'
import { actorPrincipal } from '../../http/actor'
import { Permission } from '../../modules/access/permissions'
import { requireAnyPermission } from '../../http/guards'
import { parseQueryOrThrow } from '../../http/validate'
import { sendSuccess } from '../../http/envelope'
import { catalogueWorkflowQuerySchema } from '../../schemas/catalogueWorkflow'
import { listCatalogueWorkflow } from '../../modules/operations/catalogue/catalogueWorkflow.service'

export function registerCatalogueWorkflowRoutes(fastify: FastifyInstance) {
  for (const kind of ['PROPERTY', 'AUCTION'] as const) {
    const path =
      kind === 'PROPERTY' ? '/properties/workflow' : '/auctions/workflow'
    const permissions =
      kind === 'PROPERTY'
        ? [Permission.CatalogueRead, Permission.PropertyPublish]
        : [Permission.CatalogueRead]
    fastify.get(
      path,
      { preHandler: requireAnyPermission(permissions) },
      async (request, reply) => {
        const { cursor, limit, ...filters } = parseQueryOrThrow(
          catalogueWorkflowQuerySchema,
          request.query
        )
        const reviews = canSeeReviewWork(actorPrincipal(request))
        const result = await listCatalogueWorkflow(
          fastify.elasticsearch,
          kind,
          filters,
          reviews,
          { cursor, limit }
        )
        return sendSuccess(
          reply,
          {
            items: result.items,
            total: result.total,
            offset: result.offset,
            facets: result.facets
          },
          200,
          { limit: result.limit, nextCursor: result.nextCursor }
        )
      }
    )
  }
}
