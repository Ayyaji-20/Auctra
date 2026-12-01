import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import {
  addApproverGroup,
  getApproverGroups,
  removeApproverGroup
} from '../../modules/operations/approverGroup.service'
import { Permission } from '../../modules/access/permissions'
import { requirePermission } from '../../http/guards'
import { addApproverGroupBodySchema } from '../../schemas/approverGroups'
import { idParamSchema } from '../../schemas/shared'
import { sendSuccess } from '../../http/envelope'

const approverGroupRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/approverGroups',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (_request, reply) => {
      const data = await getApproverGroups(fastify)
      return sendSuccess(reply, data, 200)
    }
  )

  fastify.post(
    '/approverGroups',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(
        addApproverGroupBodySchema,
        request.body
      )
      const item = await addApproverGroup(
        fastify,
        body,
        actorId(request),
        request.id
      )
      return sendSuccess(reply, item, 201)
    }
  )

  fastify.delete(
    '/approverGroups/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid approver group id',
        code: 'INVALID_APPROVER_GROUP_ID'
      })
      const result = await removeApproverGroup(
        fastify,
        params.id,
        actorId(request),
        request.id
      )
      return sendSuccess(reply, result, 200)
    }
  )
}

export default approverGroupRoutes
