import type { FastifyInstance } from 'fastify'
import type { UserGroup } from '@prisma/client'
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError
} from '../../http/errors'
import {
  isPrismaRecordNotFoundError,
  isPrismaUniqueConstraintError
} from '../../infra/prismaErrors'
import type {
  BulkAddGroupPermissionsOut,
  GroupOut
} from '../../interfaces/access.interface'
import {
  GROUP_CODE_PATTERN,
  isSystemGroupCode,
  isSuperAdminGroupCode,
  normalizeGroupCode
} from './constants'
import { deriveCodeFromName } from './deriveCode'
import { resolvePermissionIdsByCodes } from './permission.service'
import { invalidatePrincipalCache } from '../auth/principalCache'
import { humanAuditEvent, recordAuditEvent } from '../audit/audit.service'
import type { RequestActor } from '../../http/actor'
import type { DbClient } from '../../infra/db'
import {
  bumpUserGroupVersion,
  createUserGroup,
  deleteUserGroupById,
  findManyUserGroupsWithPermissions,
  findUserGroupById,
  findUserGroupByIdWithPermissions,
  findUserGroupCodeById,
  lockUserGroupWithPermissions,
  updateUserGroupByIdAndVersion,
  updateUserGroupStatusByIdVersionFrom
} from '../../dao/userGroup.dao'
import { countUserGroupMembers } from '../../dao/userGroupMember.dao'
import {
  createUserGroupPermissions,
  deleteUserGroupPermission,
  deleteUserGroupPermissionsByGroup
} from '../../dao/userGroupPermission.dao'
import { findPermissionByCode } from '../../dao/permission.dao'

type GroupWithPermissions = UserGroup & {
  permissions: { permission: { id: string; code: string } }[]
}

function toOut(group: GroupWithPermissions): GroupOut {
  return {
    id: group.id,
    code: group.code,
    name: group.name,
    description: group.description,
    status: group.status,
    version: group.version,
    permissionIds: group.permissions.map((gp) => gp.permission.id).sort(),
    permissionCodes: group.permissions.map((gp) => gp.permission.code).sort(),
    createdAt: group.createdAt.toISOString(),
    updatedAt: group.updatedAt.toISOString()
  }
}

async function loadGroup(
  fastify: FastifyInstance,
  id: string
): Promise<GroupWithPermissions> {
  const group = await findUserGroupByIdWithPermissions(fastify.prisma, id)
  if (!group) {
    throw new NotFoundError('Group not found', 'GROUP_NOT_FOUND')
  }
  return group
}

async function lockGroup(
  tx: DbClient,
  id: string
): Promise<GroupWithPermissions> {
  try {
    return await lockUserGroupWithPermissions(tx, id)
  } catch (error) {
    if (isPrismaRecordNotFoundError(error)) {
      throw new NotFoundError('Group not found', 'GROUP_NOT_FOUND')
    }
    throw error
  }
}

function assertValidGroupCode(code: string): string {
  const normalized = normalizeGroupCode(code)
  if (!GROUP_CODE_PATTERN.test(normalized)) {
    throw new BadRequestError(
      'Group name must derive to uppercase letters, digits, or underscore',
      'INVALID_GROUP_CODE'
    )
  }
  return normalized
}

function permissionCodesOf(group: GroupWithPermissions): string[] {
  return group.permissions.map((entry) => entry.permission.code).sort()
}

async function auditGroup(
  db: DbClient,
  actor: RequestActor,
  event: Omit<Parameters<typeof humanAuditEvent>[1], 'targetType'>
): Promise<void> {
  await recordAuditEvent(
    db,
    humanAuditEvent(actor, { targetType: 'user_group', ...event })
  )
}

async function assertGroupCanBeDisabled(
  fastify: FastifyInstance,
  groupId: string
): Promise<void> {
  const group = await findUserGroupCodeById(fastify.prisma, groupId)
  if (group && isSuperAdminGroupCode(group.code)) {
    throw new ForbiddenError(
      'SUPER_ADMIN group cannot be disabled',
      'GROUP_PROTECTED'
    )
  }
}

export async function listGroups(
  fastify: FastifyInstance
): Promise<{ items: GroupOut[] }> {
  const groups = await findManyUserGroupsWithPermissions(fastify.prisma)
  return { items: groups.map(toOut) }
}

export async function getGroupById(
  fastify: FastifyInstance,
  id: string
): Promise<GroupOut> {
  return toOut(await loadGroup(fastify, id))
}

export async function createGroup(
  fastify: FastifyInstance,
  input: {
    name: string
    description?: string
  },
  actor: RequestActor
): Promise<GroupOut> {
  const name = input.name.trim()
  const code = assertValidGroupCode(deriveCodeFromName(name))

  try {
    const group = await fastify.prisma.$transaction(async (tx) => {
      const created = await createUserGroup(tx, {
        code,
        name,
        description: input.description?.trim() || null
      })
      await auditGroup(tx, actor, {
        action: 'GROUP_CREATED',
        targetId: created.id,
        afterData: { code, name, description: created.description }
      })
      return created
    })

    fastify.log.info(
      { groupId: group.id, code, actorId: actor.userId },
      'group created'
    )
    return getGroupById(fastify, group.id)
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError('Group code already exists', 'GROUP_EXISTS')
    }
    throw error
  }
}

export async function updateGroup(
  fastify: FastifyInstance,
  id: string,
  input: { name?: string; description?: string | null; version: number },
  actor: RequestActor
): Promise<GroupOut> {
  const current = await findUserGroupById(fastify.prisma, id)
  if (!current) {
    throw new NotFoundError('Group not found', 'GROUP_NOT_FOUND')
  }
  const name = input.name !== undefined ? input.name.trim() : current.name
  const description =
    input.description !== undefined
      ? input.description?.trim() || null
      : current.description

  await fastify.prisma.$transaction(async (tx) => {
    const result = await updateUserGroupByIdAndVersion(tx, id, input.version, {
      name,
      description,
      version: { increment: 1 }
    })
    if (result.count !== 1) {
      throw new ConflictError('Group version conflict', 'VERSION_CONFLICT')
    }
    await auditGroup(tx, actor, {
      action: 'GROUP_UPDATED',
      targetId: id,
      beforeData: { name: current.name, description: current.description },
      afterData: { name, description }
    })
  })
  return getGroupById(fastify, id)
}

export async function replaceGroupPermissions(
  fastify: FastifyInstance,
  id: string,
  version: number,
  permissionCodes: string[],
  actor: RequestActor
): Promise<GroupOut> {
  const group = await loadGroup(fastify, id)
  if (group.version !== version) {
    throw new ConflictError('Group version conflict', 'VERSION_CONFLICT')
  }

  const uniqueCodes = [...new Set(permissionCodes)]
  const permissionMap = await resolvePermissionIdsByCodes(fastify, uniqueCodes)

  await fastify.prisma.$transaction(async (tx) => {
    const claimed = await bumpUserGroupVersion(tx, id, version)
    if (claimed.count !== 1) {
      throw new ConflictError('Group version conflict', 'VERSION_CONFLICT')
    }
    const before = permissionCodesOf(await lockGroup(tx, id))

    await deleteUserGroupPermissionsByGroup(tx, id)
    if (permissionMap.size > 0) {
      await createUserGroupPermissions(
        tx,
        [...permissionMap.values()].map((permissionId) => ({
          groupId: id,
          permissionId,
          assignedBy: actor.userId
        }))
      )
    }
    await auditGroup(tx, actor, {
      action: 'GROUP_PERMISSIONS_CHANGED',
      targetId: id,
      beforeData: { permissionCodes: before },
      afterData: { permissionCodes: [...permissionMap.keys()].sort() }
    })
  })

  fastify.log.info(
    { groupId: id, permissionCodes: uniqueCodes, actorId: actor.userId },
    'group permissions replaced'
  )
  invalidatePrincipalCache()
  return getGroupById(fastify, id)
}

export async function addGroupPermission(
  fastify: FastifyInstance,
  id: string,
  permissionCode: string,
  actor: RequestActor
): Promise<GroupOut> {
  const result = await addGroupPermissions(fastify, id, [permissionCode], actor)
  if (result.skippedPermissionCodes.length > 0) {
    throw new ConflictError(
      'Permission already assigned to group',
      'GROUP_PERMISSION_EXISTS'
    )
  }
  return result.group
}

const MAX_BULK_GROUP_PERMISSIONS = 100

export async function addGroupPermissions(
  fastify: FastifyInstance,
  id: string,
  permissionCodes: string[],
  actor: RequestActor
): Promise<BulkAddGroupPermissionsOut> {
  const uniqueCodes = [
    ...new Set(permissionCodes.map((code) => code.trim().toLowerCase()))
  ]
  if (uniqueCodes.length === 0) {
    throw new BadRequestError(
      'At least one permission code is required',
      'INVALID_REQUEST_BODY'
    )
  }
  if (uniqueCodes.length > MAX_BULK_GROUP_PERMISSIONS) {
    throw new BadRequestError(
      `Cannot assign more than ${MAX_BULK_GROUP_PERMISSIONS} permissions at once`,
      'BULK_LIMIT_EXCEEDED'
    )
  }

  const group = await loadGroup(fastify, id)
  const permissionMap = await resolvePermissionIdsByCodes(fastify, uniqueCodes)
  const missing = (codes: string[]) =>
    uniqueCodes.filter((code) => !codes.includes(code))

  let before = permissionCodesOf(group)
  if (missing(before).length > 0) {
    before = await fastify.prisma.$transaction(async (tx) => {
      const current = permissionCodesOf(await lockGroup(tx, id))
      const toAdd = missing(current)
      if (toAdd.length === 0) {
        return current
      }
      await createUserGroupPermissions(
        tx,
        toAdd.map((code) => ({
          groupId: id,
          permissionId: permissionMap.get(code)!,
          assignedBy: actor.userId
        }))
      )
      await auditGroup(tx, actor, {
        action: 'GROUP_PERMISSIONS_CHANGED',
        targetId: id,
        beforeData: { permissionCodes: current },
        afterData: { permissionCodes: [...current, ...toAdd].sort() }
      })
      return current
    })
  }
  const toAdd = missing(before)
  const skippedPermissionCodes = uniqueCodes.filter((code) =>
    before.includes(code)
  )

  fastify.log.info(
    {
      groupId: id,
      addedCount: toAdd.length,
      skippedCount: skippedPermissionCodes.length,
      actorId: actor.userId
    },
    'group permissions added'
  )
  invalidatePrincipalCache()
  return {
    added: toAdd,
    skippedPermissionCodes,
    group: await getGroupById(fastify, id)
  }
}

export async function removeGroupPermission(
  fastify: FastifyInstance,
  id: string,
  permissionCode: string,
  actor: RequestActor
): Promise<GroupOut> {
  await loadGroup(fastify, id)
  const normalized = permissionCode.trim().toLowerCase()

  const permission = await findPermissionByCode(fastify.prisma, normalized)
  if (!permission) {
    throw new NotFoundError('Permission not found', 'PERMISSION_NOT_FOUND')
  }

  await fastify.prisma.$transaction(async (tx) => {
    const before = permissionCodesOf(await lockGroup(tx, id))
    const result = await deleteUserGroupPermission(tx, id, permission.id)
    if (result.count === 0) {
      throw new NotFoundError(
        'Permission not assigned to group',
        'GROUP_PERMISSION_NOT_FOUND'
      )
    }
    await auditGroup(tx, actor, {
      action: 'GROUP_PERMISSIONS_CHANGED',
      targetId: id,
      beforeData: { permissionCodes: before },
      afterData: {
        permissionCodes: before.filter((code) => code !== normalized)
      }
    })
  })

  fastify.log.info(
    { groupId: id, permissionCode: normalized, actorId: actor.userId },
    'group permission removed'
  )
  invalidatePrincipalCache()
  return getGroupById(fastify, id)
}

export async function disableGroup(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actor: RequestActor
): Promise<GroupOut> {
  await assertGroupCanBeDisabled(fastify, id)
  return transitionGroup(fastify, id, version, actor, 'ACTIVE', 'DISABLED')
}

export async function enableGroup(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actor: RequestActor
): Promise<GroupOut> {
  return transitionGroup(fastify, id, version, actor, 'DISABLED', 'ACTIVE')
}

async function transitionGroup(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actor: RequestActor,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED'
): Promise<GroupOut> {
  await fastify.prisma.$transaction(async (tx) => {
    const result = await updateUserGroupStatusByIdVersionFrom(
      tx,
      id,
      version,
      from,
      to
    )
    if (result.count !== 1) {
      const current = await findUserGroupById(tx, id)
      if (!current) {
        throw new NotFoundError('Group not found', 'GROUP_NOT_FOUND')
      }
      if (current.version !== version) {
        throw new ConflictError('Group version conflict', 'VERSION_CONFLICT')
      }
      throw new ConflictError(
        `Group cannot transition from ${current.status} to ${to}`,
        'GROUP_STATE_CONFLICT'
      )
    }
    await auditGroup(tx, actor, {
      action: to === 'DISABLED' ? 'GROUP_DISABLED' : 'GROUP_ENABLED',
      targetId: id,
      beforeData: { status: from },
      afterData: { status: to }
    })
  })
  fastify.log.info(
    { groupId: id, from, to, actorId: actor.userId },
    'group status changed'
  )
  invalidatePrincipalCache()
  return getGroupById(fastify, id)
}

export async function deleteGroup(
  fastify: FastifyInstance,
  id: string,
  actor: RequestActor
): Promise<void> {
  const group = await loadGroup(fastify, id)
  if (isSystemGroupCode(group.code)) {
    throw new ForbiddenError(
      'System groups cannot be deleted',
      'GROUP_PROTECTED'
    )
  }

  const memberCount = await countUserGroupMembers(fastify.prisma, id)
  if (memberCount > 0) {
    throw new ConflictError(
      'Group has members and cannot be deleted',
      'GROUP_HAS_MEMBERS'
    )
  }

  await fastify.prisma.$transaction(async (tx) => {
    await deleteUserGroupPermissionsByGroup(tx, id)
    await deleteUserGroupById(tx, id)
    await auditGroup(tx, actor, {
      action: 'GROUP_DELETED',
      targetId: id,
      beforeData: {
        code: group.code,
        name: group.name,
        permissionCodes: permissionCodesOf(group)
      }
    })
  })

  fastify.log.info(
    { groupId: id, code: group.code, actorId: actor.userId },
    'group deleted'
  )
}
