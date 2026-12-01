import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { reviewPropertyDocument } from '../../modules/operations/properties/propertyDocumentReview.service'
import { requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import { propertyDocumentReviewBodySchema } from '../../schemas/propertyDocumentReview'
import { idParamSchema } from '../../schemas/shared'
import { sendSuccess } from '../../http/envelope'

const propertyDocumentRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.patch(
    '/property-documents/:id/review',
    { preHandler: requirePermission(Permission.PropertyPublish) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid property document id'
      })
      const body = parseRequestBodyOrThrow(
        propertyDocumentReviewBodySchema,
        request.body
      )
      return sendSuccess(
        reply,
        await reviewPropertyDocument(fastify, {
          documentId: params.id,
          actorUserId: actorId(request),
          requestId: request.id,
          body
        }),
        200
      )
    }
  )
}

export default propertyDocumentRoutes
