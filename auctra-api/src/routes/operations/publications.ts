import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import {
  archiveProperty,
  publishProperty,
  sendBackPropertyUpdate,
  unpublishProperty
} from '../../modules/operations/properties/propertyLifecycle.service'
import {
  editUnpublishedProperty,
  getPropertyDraft
} from '../../modules/operations/properties/propertyEdit.service'
import { requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  archivePropertyBodySchema,
  publicationActionBodySchema
} from '../../schemas/publication'
import { correctCandidateBodySchema } from '../../schemas/candidateCorrection'
import { idParamSchema } from '../../schemas/shared'
import { sendSuccess } from '../../http/envelope'

const publicationRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    '/properties/:id/publication',
    { preHandler: requirePermission(Permission.PropertyPublish) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid property id'
      })
      const body = parseRequestBodyOrThrow(
        publicationActionBodySchema,
        request.body
      )
      const actor = {
        propertyId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        version: body.version
      }
      const result =
        body.action === 'PUBLISH'
          ? await publishProperty(fastify, {
              ...actor,
              reviewCase: body.reviewCase
            })
          : body.action === 'SEND_BACK_UPDATE'
            ? await sendBackPropertyUpdate(fastify, {
                ...actor,
                note: body.note
              })
            : await unpublishProperty(fastify, {
                ...actor,
                reasonCode: body.reasonCode,
                reasonNote: body.reasonNote
              })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.patch(
    '/properties/:id/archive',
    { preHandler: requirePermission(Permission.PropertyPublish) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid property id'
      })
      const body = parseRequestBodyOrThrow(
        archivePropertyBodySchema,
        request.body
      )
      const result = await archiveProperty(fastify, {
        propertyId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        version: body.version,
        reason: body.reason
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.patch(
    '/properties/:id/edit',
    { preHandler: requirePermission(Permission.PropertyPublish) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid property id'
      })
      const body = parseRequestBodyOrThrow(
        correctCandidateBodySchema,
        request.body
      )
      const result = await editUnpublishedProperty(fastify, {
        publicId: params.id, // the route uses :id for publicId in publication APIs
        actorUserId: actorId(request),
        requestId: request.id,
        version: body.version,
        corrections: body.corrections
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.get(
    '/properties/:id/draft',
    { preHandler: requirePermission(Permission.PropertyPublish) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid property id'
      })
      const result = await getPropertyDraft(fastify, params.id)
      return sendSuccess(reply, result, 200)
    }
  )
}

export default publicationRoutes
