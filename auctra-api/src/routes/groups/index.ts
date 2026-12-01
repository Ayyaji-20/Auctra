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
  addGroupPermission,
  addGroupPermissions,
  createGroup,
  deleteGroup,
  disableGroup,
  enableGroup,
  getGroupById,
  listGroups,
  removeGroupPermission,
  replaceGroupPermissions,
  updateGroup
} from '../../modules/access/group.service'
import {
  bulkAssignUsersToGroup,
  listGroupMembers
} from '../../modules/access/membership.service'
import { idParamSchema, versionBodySchema } from '../../schemas/shared'
import {
  bulkGroupMembersBodySchema,
  createGroupBodySchema,
  deleteGroupPermissionBodySchema,
  groupPermissionBodySchema,
  replaceGroupPermissionsBodySchema,
  updateGroupBodySchema
} from '../../schemas/groups'

const groupRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get(
    '/',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (_request, reply) => {
      const data = await listGroups(fastify)
      return sendSuccess(reply, data)
    }
  )

  fastify.post(
    '/',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const body = parseRequestBodyOrThrow(createGroupBodySchema, request.body)
      const group = await createGroup(fastify, body, requestActor(request))
      return sendSuccess(reply, group, 201)
    }
  )

  fastify.get(
    '/:id/members',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const data = await listGroupMembers(fastify, params.id)
      return sendSuccess(reply, data)
    }
  )

  fastify.post(
    '/:id/members',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(
        bulkGroupMembersBodySchema,
        request.body
      )
      const result = await bulkAssignUsersToGroup(
        fastify,
        params.id,
        body.userIds,
        requestActor(request)
      )
      return sendSuccess(reply, result, 201)
    }
  )

  fastify.get(
    '/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const group = await getGroupById(fastify, params.id)
      return sendSuccess(reply, group)
    }
  )

  fastify.patch(
    '/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(updateGroupBodySchema, request.body)
      const group = await updateGroup(
        fastify,
        params.id,
        body,
        requestActor(request)
      )
      return sendSuccess(reply, group)
    }
  )

  fastify.put(
    '/:id/permissions',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(
        replaceGroupPermissionsBodySchema,
        request.body
      )
      const group = await replaceGroupPermissions(
        fastify,
        params.id,
        body.version,
        body.permissionCodes,
        requestActor(request)
      )
      return sendSuccess(reply, group)
    }
  )

  fastify.post(
    '/:id/permissions',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(
        groupPermissionBodySchema,
        request.body
      )
      if ('permissionCodes' in body) {
        const result = await addGroupPermissions(
          fastify,
          params.id,
          body.permissionCodes,
          requestActor(request)
        )
        return sendSuccess(reply, result)
      }
      const group = await addGroupPermission(
        fastify,
        params.id,
        body.permissionCode,
        requestActor(request)
      )
      return sendSuccess(reply, group)
    }
  )

  fastify.delete(
    '/:id/permissions',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(
        deleteGroupPermissionBodySchema,
        request.body
      )
      const group = await removeGroupPermission(
        fastify,
        params.id,
        body.permissionCode,
        requestActor(request)
      )
      return sendSuccess(reply, group)
    }
  )

  fastify.post(
    '/:id/disable',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)
      const group = await disableGroup(
        fastify,
        params.id,
        body.version,
        requestActor(request)
      )
      return sendSuccess(reply, group)
    }
  )

  fastify.post(
    '/:id/enable',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      const body = parseRequestBodyOrThrow(versionBodySchema, request.body)
      const group = await enableGroup(
        fastify,
        params.id,
        body.version,
        requestActor(request)
      )
      return sendSuccess(reply, group)
    }
  )

  fastify.delete(
    '/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid group id',
        code: 'INVALID_GROUP_ID'
      })
      await deleteGroup(fastify, params.id, requestActor(request))
      return sendSuccess(reply, { deleted: true })
    }
  )
}

export default groupRoutes
