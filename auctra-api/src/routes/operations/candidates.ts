import type { FastifyPluginAsync } from 'fastify'
import { parseIsoDate } from '../../shared/dates'
import { actorId, actorPrincipal } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseQueryOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { correctOperationsCandidate } from '../../modules/operations/candidates/candidateCorrection.service'
import { getOperationsCandidateDetail } from '../../modules/operations/candidates/candidateDetail.service'
import { listOperationsCandidates } from '../../modules/operations/candidates/candidateQuery.service'
import {
  completeCandidateDocumentUpload,
  mintCandidateDocumentUploadUrl
} from '../../modules/operations/candidates/candidateDocumentUpload.service'
import { setCandidateDocumentVisibility } from '../../modules/operations/candidates/candidateVisibility.service'
import { requireAnyPermission, requirePermission } from '../../http/guards'
import { reviewCapabilities } from '../../lib/authorization'
import { Permission } from '../../modules/access/permissions'
import { correctCandidateBodySchema } from '../../schemas/candidateCorrection'
import {
  candidateDocumentCompleteBodySchema,
  candidateDocumentUploadUrlBodySchema
} from '../../schemas/candidateDocumentUpload'
import {
  candidateDocumentParamsSchema,
  candidateDocumentVisibilityBodySchema
} from '../../schemas/candidateDocumentVisibility'
import {
  idParamSchema,
  listOperationsCandidatesQuerySchema
} from '../../schemas/shared'
import { sendSuccess } from '../../http/envelope'

const candidateRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/candidates',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const query = parseQueryOrThrow(
        listOperationsCandidatesQuerySchema,
        request.query
      )

      const result = await listOperationsCandidates(
        fastify,
        {
          status: query.status,
          sourceId: query.sourceId,
          crawlRunId: query.crawlRunId,
          hasValidationErrors: query.hasValidationErrors,
          observedAfter: query.observedAfter
            ? parseIsoDate(query.observedAfter, 'observedAfter')
            : undefined,
          observedBefore: query.observedBefore
            ? parseIsoDate(query.observedBefore, 'observedBefore')
            : undefined,
          resolution: query.resolution,
          assetClass: query.assetClass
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

  fastify.get(
    '/candidates/:id',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid candidate id'
      })

      const detail = await getOperationsCandidateDetail(fastify, params.id)
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.patch(
    '/candidates/:id',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid candidate id'
      })

      const body = parseRequestBodyOrThrow(
        correctCandidateBodySchema,
        request.body
      )

      const detail = await correctOperationsCandidate(fastify, {
        candidateId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        ...reviewCapabilities(actorPrincipal(request)),
        ...body
      })
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.post(
    '/candidates/:id/documents/upload-url',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid candidate id'
      })
      const body = parseRequestBodyOrThrow(
        candidateDocumentUploadUrlBodySchema,
        request.body
      )

      const data = await mintCandidateDocumentUploadUrl(
        fastify,
        {
          candidateId: params.id,
          actorUserId: actorId(request),
          requestId: request.id,
          ...reviewCapabilities(actorPrincipal(request))
        },
        body
      )
      return sendSuccess(reply, data, 200)
    }
  )

  fastify.post(
    '/candidates/:id/documents/complete',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid candidate id'
      })
      const body = parseRequestBodyOrThrow(
        candidateDocumentCompleteBodySchema,
        request.body
      )

      const detail = await completeCandidateDocumentUpload(
        fastify,
        {
          candidateId: params.id,
          actorUserId: actorId(request),
          requestId: request.id,
          ...reviewCapabilities(actorPrincipal(request))
        },
        body
      )
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.patch(
    '/candidates/:id/documents/:checksumSha256/visibility',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(
        candidateDocumentParamsSchema,
        request.params,
        { message: 'Invalid candidate document params' }
      )
      const body = parseRequestBodyOrThrow(
        candidateDocumentVisibilityBodySchema,
        request.body
      )

      const detail = await setCandidateDocumentVisibility(fastify, {
        candidateId: params.id,
        checksumSha256: params.checksumSha256,
        version: body.version,
        isDeleted: body.isDeleted,
        actorUserId: actorId(request),
        requestId: request.id,
        ...reviewCapabilities(actorPrincipal(request))
      })
      return sendSuccess(reply, detail, 200)
    }
  )
}

export default candidateRoutes
