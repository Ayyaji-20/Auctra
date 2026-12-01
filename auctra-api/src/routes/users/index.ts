import type { FastifyPluginAsync } from 'fastify'
import { requestActor } from '../../http/actor'
import {
  parseParamsOrThrow,
  parseRequestBodyOrThrow
} from '../../http/validate'
import { sendSuccess } from '../../http/envelope'
import { requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  assignUserToGroup,
  revokeUserGroupMembership
} from '../../modules/access/membership.service'
import { idParamSchema, versionBodySchema } from '../../schemas/shared'
import {
  assignUserGroupBodySchema,
  createUserBodySchema,
  updateUserBodySchema,
  userGroupParamSchema
} from '../../schemas/users'
import {
  createUser,
  disableUser,
  enableUser,
  getUserDetail,
  listUsers,
  updateUser
} from '../../modules/users/user.service'

const userRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (_request, reply) => {
      const users = await listUsers(fastify)
      return sendSuccess(reply, users)
    }
  )

  fastify.post(
    '/',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(createUserBodySchema, request.body, {
        message: 'Validation failed'
      })

      const user = await createUser(fastify, body, requestActor(request))
      return sendSuccess(reply, user, 201)
    }
  )

  fastify.get(
    '/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid user id',
        code: 'INVALID_USER_ID'
      })
      const user = await getUserDetail(fastify, params.id)
      return sendSuccess(reply, user)
    }
  )

  fastify.patch(
    '/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid user id',
        code: 'INVALID_USER_ID'
      })
      const body = parseRequestBodyOrThrow(updateUserBodySchema, request.body)

      const user = await updateUser(
        fastify,
        params.id,
        body,
        requestActor(request)
      )
      return sendSuccess(reply, user)
    }
  )

  fastify.post(
    '/:id/groups',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid user id',
        code: 'INVALID_USER_ID'
      })
      const body = parseRequestBodyOrThrow(
        assignUserGroupBodySchema,
        request.body
      )

      const access = await assignUserToGroup(
        fastify,
        params.id,
        body.groupId,
        requestActor(request)
      )
      return sendSuccess(reply, access)
    }
  )

  fastify.delete(
    '/:id/groups/:groupId',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const parsed = parseParamsOrThrow(userGroupParamSchema, request.params, {
        message: 'Invalid request',
        code: 'INVALID_REQUEST'
      })
      const access = await revokeUserGroupMembership(
        fastify,
        parsed.id,
        parsed.groupId,
        requestActor(request)
      )
      return sendSuccess(reply, access)
    }
  )

  fastify.post(
    '/:id/disable',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid user id',
        code: 'INVALID_USER_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)

      const user = await disableUser(
        fastify,
        params.id,
        body.version,
        requestActor(request)
      )
      return sendSuccess(reply, user)
    }
  )

  fastify.post(
    '/:id/enable',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid user id',
        code: 'INVALID_USER_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)

      const user = await enableUser(
        fastify,
        params.id,
        body.version,
        requestActor(request)
      )
      return sendSuccess(reply, user)
    }
  )
}

export default userRoutes
