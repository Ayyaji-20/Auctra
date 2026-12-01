import { z } from 'zod'
import { Permission } from '../modules/access/permissions'

export const createGroupBodySchema = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2000).optional()
  })
  .strict()

export const updateGroupBodySchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  version: z.number().int().positive()
})

export const replaceGroupPermissionsBodySchema = z
  .object({
    version: z.number().int().positive(),
    permissionCodes: z.array(z.nativeEnum(Permission))
  })
  .strict()

export const groupPermissionCodeBodySchema = z
  .object({
    permissionCode: z.nativeEnum(Permission)
  })
  .strict()

export const groupPermissionCodesBodySchema = z
  .object({
    permissionCodes: z.array(z.nativeEnum(Permission)).min(1).max(100)
  })
  .strict()

export const groupPermissionBodySchema = z.union([
  groupPermissionCodeBodySchema,
  groupPermissionCodesBodySchema
])

export const deleteGroupPermissionBodySchema = groupPermissionCodeBodySchema

export const bulkGroupMembersBodySchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(100)
})
