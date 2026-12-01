import { getReviewCaseActivity } from '../../modules/operations/reviewCases/reviewCaseActivity.service'
import { reviewCaseActivityQuerySchema } from '../../schemas/reviewCaseActivity'
import type { FastifyPluginAsync } from 'fastify'
import { actorId, actorPrincipal } from '../../http/actor'
import {
  canSeeReviewWork,
  hasPermission,
  reviewCapabilities
} from '../../lib/authorization'
import {
  parseParamsOrThrow,
  parseQueryOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { decideReviewCase } from '../../modules/operations/reviewCases/approval/reviewCaseDecision.service'
import { getReviewCaseApprovalWorkspace } from '../../modules/operations/reviewCases/approval/reviewCaseApprovalWorkspace.service'
import { saveReviewCaseWorkspace } from '../../modules/operations/reviewCases/approval/reviewCaseWorkspaceSave.service'
import { reviewCaseWorkspaceSaveSchema } from '../../schemas/reviewCaseWorkspaceSave'
import { reviewCasePairApprovalSchema } from '../../schemas/reviewCasePairApproval'
import { approveReviewCasePair } from '../../modules/operations/reviewCases/approval/reviewCasePairApproval.service'
import { reviewCaseSubjectDecisionSchema } from '../../schemas/reviewCaseSubjectDecision'
import { decideReviewCaseSubject } from '../../modules/operations/reviewCases/approval/reviewCaseSubjectDecision.service'
import { reviewCasePairSubmitSchema } from '../../schemas/reviewCasePairSubmit'
import { submitReviewCasePair } from '../../modules/operations/reviewCases/approval/reviewCasePairSubmit.service'
import { getReviewCaseDetail } from '../../modules/operations/reviewCases/reviewCaseDetail.service'
import { updateReviewCaseDraft } from '../../modules/operations/reviewCases/reviewCaseDraft.service'
import { mergeReviewCases } from '../../modules/operations/reviewCases/reviewCaseMerge.service'
import { separateReviewCase } from '../../modules/operations/reviewCases/reviewCaseSeparate.service'
import {
  getReviewCaseNavigation,
  listReviewCases,
  resolveReviewCaseFilters
} from '../../modules/operations/reviewCases/reviewCaseQuery.service'
import { submitReviewCase } from '../../modules/operations/reviewCases/reviewCaseSubmit.service'
import { getWorkflowMetrics } from '../../modules/operations/workflowMetrics.service'
import {
  forbidUnless,
  requireAnyPermission,
  requireHumanAuth,
  requirePermission
} from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  listReviewCasesQuerySchema,
  reviewCaseDecisionBodySchema,
  reviewCaseDraftBodySchema,
  reviewCaseMergeBodySchema,
  reviewCaseSubmitBodySchema
} from '../../schemas/reviewCase'
import { idParamSchema } from '../../schemas/shared'
import { sendSuccess } from '../../http/envelope'

const reviewCaseRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/reviewCases',
    { preHandler: requireHumanAuth() },
    async (request, reply) => {
      const query = parseQueryOrThrow(listReviewCasesQuerySchema, request.query)
      // inbox=approval is approver-only. Other list filters (e.g. Rejected on
      // Properties) are used by both stewards and approvers with catalogue access.
      const principal = actorPrincipal(request)
      forbidUnless(
        query.inbox === 'approval'
          ? hasPermission(principal, Permission.CandidateApprove)
          : canSeeReviewWork(principal)
      )

      const filters = await resolveReviewCaseFilters(fastify, query, {
        userId: actorId(request),
        isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
      })
      const result = await listReviewCases(
        fastify,
        { ...filters, includeFacets: query.includeFacets },
        { cursor: query.cursor, limit: query.limit }
      )

      return sendSuccess(
        reply,
        {
          items: result.items,
          total: result.total,
          totalCapped: result.totalCapped,
          ...(result.facets ? { facets: result.facets } : {})
        },
        200,
        { nextCursor: result.nextCursor, limit: result.limit }
      )
    }
  )

  fastify.get(
    '/reviewCases/:id',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const detail = await getReviewCaseDetail(fastify, params.id)
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.get(
    '/reviewCases/:id/activity',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params)
      const query = parseQueryOrThrow(
        reviewCaseActivityQuerySchema,
        request.query
      )
      const result = await getReviewCaseActivity(
        fastify,
        params.id,
        query.subjectKind,
        query
      )
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.get(
    '/reviewCases/:id/approval-workspace',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const result = await getReviewCaseApprovalWorkspace(fastify, params.id, {
        userId: actorId(request),
        ...reviewCapabilities(actorPrincipal(request)),
        isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.patch(
    '/reviewCases/:id/approval-workspace/draft',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCaseWorkspaceSaveSchema,
        request.body
      )
      const result = await saveReviewCaseWorkspace(fastify, {
        ...body,
        reviewCaseId: params.id,
        requestId: request.id,
        actor: {
          userId: actorId(request),
          ...reviewCapabilities(actorPrincipal(request)),
          isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
        }
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.post(
    '/reviewCases/:id/approval-workspace/approve',
    { preHandler: requireAnyPermission([Permission.CandidateApprove]) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCasePairApprovalSchema,
        request.body
      )
      const result = await approveReviewCasePair(fastify, {
        ...body,
        reviewCaseId: params.id,
        requestId: request.id,
        actor: {
          userId: actorId(request),
          ...reviewCapabilities(actorPrincipal(request)),
          isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
        }
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.post(
    '/reviewCases/:id/approval-workspace/subject-decisions',
    { preHandler: requireAnyPermission([Permission.CandidateApprove]) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCaseSubjectDecisionSchema,
        request.body
      )
      const result = await decideReviewCaseSubject(fastify, {
        ...body,
        reviewCaseId: params.id,
        requestId: request.id,
        actor: {
          userId: actorId(request),
          ...reviewCapabilities(actorPrincipal(request)),
          isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
        }
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.post(
    '/reviewCases/:id/approval-workspace/submit',
    { preHandler: requireAnyPermission([Permission.CandidateReview]) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCasePairSubmitSchema,
        request.body
      )
      const result = await submitReviewCasePair(fastify, {
        ...body,
        reviewCaseId: params.id,
        requestId: request.id,
        actor: {
          userId: actorId(request),
          ...reviewCapabilities(actorPrincipal(request)),
          isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
        }
      })
      return sendSuccess(reply, result, 200)
    }
  )

  fastify.get(
    '/reviewCases/:id/navigation',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const query = parseQueryOrThrow(listReviewCasesQuerySchema, request.query)
      const filters = await resolveReviewCaseFilters(fastify, query, {
        userId: actorId(request),
        isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false
      })
      const nav = await getReviewCaseNavigation(fastify, params.id, filters)

      return sendSuccess(reply, nav, 200)
    }
  )

  fastify.route({
    method: ['PATCH', 'PUT'],
    url: '/reviewCases/:id/draft',
    preHandler: requireAnyPermission([
      Permission.CandidateReview,
      Permission.CandidateApprove
    ]),
    handler: async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCaseDraftBodySchema,
        request.body
      )
      const detail = await updateReviewCaseDraft(fastify, {
        reviewCaseId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        ...reviewCapabilities(actorPrincipal(request)),
        ...body
      })
      return sendSuccess(reply, detail, 200)
    }
  })

  fastify.post(
    '/reviewCases/:id/merge',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCaseMergeBodySchema,
        request.body
      )
      const detail = await mergeReviewCases(fastify, {
        targetReviewCaseId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        ...body
      })
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.post(
    '/reviewCases/:id/separate',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const detail = await separateReviewCase(fastify, {
        reviewCaseId: params.id,
        actorUserId: actorId(request),
        requestId: request.id
      })
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.post(
    '/reviewCases/:id/submit',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCaseSubmitBodySchema,
        request.body
      )
      const detail = await submitReviewCase(fastify, {
        reviewCaseId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        ...body
      })
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.post(
    '/reviewCases/:id/decisions',
    {
      preHandler: requireAnyPermission([
        Permission.CandidateReview,
        Permission.CandidateApprove
      ])
    },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid review case id'
      })
      const body = parseRequestBodyOrThrow(
        reviewCaseDecisionBodySchema,
        request.body
      )
      const detail = await decideReviewCase(fastify, {
        reviewCaseId: params.id,
        actorUserId: actorId(request),
        requestId: request.id,
        isSuperAdmin: actorPrincipal(request).isSuperAdmin ?? false,
        ...reviewCapabilities(actorPrincipal(request)),
        ...body
      })
      return sendSuccess(reply, detail, 200)
    }
  )

  fastify.get(
    '/workflowMetrics',
    { preHandler: requirePermission(Permission.CandidateReview) },
    async (_request, reply) => {
      const metrics = await getWorkflowMetrics(fastify)
      return sendSuccess(reply, metrics, 200)
    }
  )
}

export default reviewCaseRoutes
