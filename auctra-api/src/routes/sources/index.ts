import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { sendSuccess } from '../../http/envelope'
import { requireAnyPermission, requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  createSource,
  disableSource,
  enableSource,
  getSourceById,
  listReadableSources,
  listSources
} from '../../modules/sources/source.service'
import { idParamSchema, versionBodySchema } from '../../schemas/shared'
import { createSourceBodySchema } from '../../schemas/sources'

const sourceRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/readable',
    {
      preHandler: requireAnyPermission([
        Permission.CatalogueRead,
        Permission.CandidateReview,
        Permission.SourceManage
      ])
    },
    async (_request, reply) => {
      const data = await listReadableSources(fastify)
      return sendSuccess(reply, data)
    }
  )

  fastify.get(
    '/',
    { preHandler: requirePermission(Permission.SourceManage) },
    async (_request, reply) => {
      const data = await listSources(fastify)
      return sendSuccess(reply, data)
    }
  )

  fastify.get(
    '/:id',
    { preHandler: requirePermission(Permission.SourceManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid source id',
        code: 'INVALID_SOURCE_ID'
      })
      const source = await getSourceById(fastify, params.id)
      return sendSuccess(reply, source)
    }
  )

  fastify.post(
    '/',
    { preHandler: requirePermission(Permission.SourceManage) },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(createSourceBodySchema, request.body)
      const source = await createSource(fastify, body, actorId(request))
      return sendSuccess(reply, source, 201)
    }
  )

  fastify.post(
    '/:id/disable',
    { preHandler: requirePermission(Permission.SourceManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid source id',
        code: 'INVALID_SOURCE_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)
      const source = await disableSource(
        fastify,
        params.id,
        body.version,
        actorId(request)
      )
      return sendSuccess(reply, source)
    }
  )

  fastify.post(
    '/:id/enable',
    { preHandler: requirePermission(Permission.SourceManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid source id',
        code: 'INVALID_SOURCE_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)
      const source = await enableSource(
        fastify,
        params.id,
        body.version,
        actorId(request)
      )
      return sendSuccess(reply, source)
    }
  )
}

export default sourceRoutes
