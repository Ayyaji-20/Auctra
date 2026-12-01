import type { FastifyPluginAsync } from 'fastify'
import { parseParamsOrThrow } from '../../http/validate'
import { sendSuccess } from '../../http/envelope'
import { requirePermission } from '../../http/guards'
import { Permission } from '../../modules/access/permissions'
import {
  getPermissionById,
  listPermissions
} from '../../modules/access/permission.service'
import { idParamSchema } from '../../schemas/shared'

const permissionRoutes: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.get(
    '/',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (_request, reply) => {
      const data = await listPermissions(fastify)
      return sendSuccess(reply, data)
    }
  )

  fastify.get(
    '/:id',
    { preHandler: requirePermission(Permission.AccessManage) },
    async (request, reply) => {
      const params = parseParamsOrThrow(idParamSchema, request.params, {
        message: 'Invalid permission id',
        code: 'INVALID_PERMISSION_ID'
      })
      const permission = await getPermissionById(fastify, params.id)
      return sendSuccess(reply, permission)
    }
  )
}
export default permissionRoutes
