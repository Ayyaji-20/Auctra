import type { FastifyInstance } from 'fastify'
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError
} from '../../http/errors'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import type {
  BulkAssignGroupMembersOut,
  GroupMemberOut
} from '../../interfaces/access.interface'
import { isSuperAdminGroupCode, normalizeGroupCode } from './constants'
import type { Principal } from '../../lib/principal'
import { allPermissionCodes } from './permissions'
import { getGroupById } from './group.service'
import { invalidatePrincipalCache } from '../auth/principalCache'
import {
  humanAuditEvent,
  recordAuditEvent,
  recordAuditEvents
} from '../audit/audit.service'
import type { RequestActor } from '../../http/actor'
import {
  findUserById,
  findUserByIdWithMemberships,
  findUserIdsByIds
} from '../../dao/user.dao'
import { findSuperAdminGroup, findUserGroupById } from '../../dao/userGroup.dao'
import {
  countActiveSuperAdminMembers as countActiveSuperAdminGroupMembers,
  createUserGroupMember,
  createUserGroupMembers,
  deleteUserGroupMember,
  findGroupMembers,
  findGroupMembersByUserIds,
  findGroupMemberUserIds,
  findUserGroupMember
} from '../../dao/userGroupMember.dao'

export function assertCanManageSuperAdminMembership(
  groupCode: string,
  actor: Principal
): void {
  if (!isSuperAdminGroupCode(normalizeGroupCode(groupCode))) {
    return
  }

  if (actor.identityType === 'HUMAN' && actor.isSuperAdmin === true) {
    return
  }

  throw new ForbiddenError(
    'Only a Super Admin can manage SUPER_ADMIN membership',
    'SUPER_ADMIN_MEMBERSHIP_FORBIDDEN'
  )
}

function membershipAudit(
  actor: RequestActor,
  action: 'GROUP_MEMBER_ADDED' | 'GROUP_MEMBER_REMOVED',
  userId: string,
  group: { id: string; code: string }
) {
  return humanAuditEvent(actor, {
    action,
    targetType: 'user',
    targetId: userId,
    afterData: { groupId: group.id, groupCode: group.code }
  })
}

export type EffectiveAccess = {
  groupCodes: string[]
  effectivePermissions: string[]
}

export function computeEffectiveAccess(
  memberships: {
    group: {
      code: string
      status: string
      permissions: { permission: { code: string } }[]
    }
  }[]
): EffectiveAccess {
  const groupCodes: string[] = []
  const permissionSet = new Set<string>()
  let isSuperAdmin = false

  for (const membership of memberships) {
    if (membership.group.status !== 'ACTIVE') {
      continue
    }
    groupCodes.push(membership.group.code)
    if (isSuperAdminGroupCode(normalizeGroupCode(membership.group.code))) {
      isSuperAdmin = true
    }
    for (const gp of membership.group.permissions) {
      permissionSet.add(gp.permission.code)
    }
  }

  groupCodes.sort()
  return {
    groupCodes,
    effectivePermissions: isSuperAdmin
      ? [...allPermissionCodes()].sort()
      : [...permissionSet].sort()
  }
}

export async function getEffectiveAccessForUser(
  fastify: FastifyInstance,
  userId: string
): Promise<EffectiveAccess> {
  const user = await findUserByIdWithMemberships(fastify.prisma, userId)
  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }
  return computeEffectiveAccess(user.groupMemberships)
}

async function countActiveSuperAdminMembers(
  fastify: FastifyInstance,
  excludeUserId?: string
): Promise<number> {
  const superAdmin = await findSuperAdminGroup(fastify.prisma)
  if (!superAdmin || superAdmin.status !== 'ACTIVE') {
    return 0
  }

  return countActiveSuperAdminGroupMembers(
    fastify.prisma,
    superAdmin.id,
    excludeUserId
  )
}

export async function assertCanRevokeSuperAdminMembership(
  fastify: FastifyInstance,
  userId: string,
  groupCode: string
): Promise<void> {
  if (!isSuperAdminGroupCode(normalizeGroupCode(groupCode))) {
    return
  }

  const remaining = await countActiveSuperAdminMembers(fastify, userId)
  if (remaining === 0) {
    throw new ForbiddenError(
      'Cannot remove the last active SUPER_ADMIN membership',
      'MEMBERSHIP_PROTECTED'
    )
  }
}

export async function assertCanDisableSuperAdminUser(
  fastify: FastifyInstance,
  userId: string
): Promise<void> {
  const superAdmin = await findSuperAdminGroup(fastify.prisma)
  if (!superAdmin || superAdmin.status !== 'ACTIVE') {
    return
  }

  const membership = await findUserGroupMember(
    fastify.prisma,
    userId,
    superAdmin.id
  )
  if (!membership) {
    return
  }

  const remaining = await countActiveSuperAdminMembers(fastify, userId)
  if (remaining === 0) {
    throw new ForbiddenError(
      'Cannot disable the last active SUPER_ADMIN user',
      'USER_PROTECTED'
    )
  }
}

const MAX_BULK_GROUP_MEMBERS = 100

function toGroupMemberOut(membership: {
  userId: string
  groupId: string
  assignedBy: string | null
  createdAt: Date
  user: {
    id: string
    email: string | null
    phone: string | null
    displayName: string | null
    status: string
  }
}): GroupMemberOut {
  return {
    userId: membership.user.id,
    groupId: membership.groupId,
    email: membership.user.email,
    phone: membership.user.phone,
    displayName: membership.user.displayName,
    userStatus: membership.user.status,
    assignedBy: membership.assignedBy,
    assignedAt: membership.createdAt.toISOString()
  }
}

export async function listGroupMembers(
  fastify: FastifyInstance,
  groupId: string
): Promise<{ items: GroupMemberOut[] }> {
  await getGroupById(fastify, groupId)

  const members = await findGroupMembers(fastify.prisma, groupId)

  return { items: members.map(toGroupMemberOut) }
}

export async function bulkAssignUsersToGroup(
  fastify: FastifyInstance,
  groupId: string,
  userIds: string[],
  actor: RequestActor
): Promise<BulkAssignGroupMembersOut> {
  const uniqueUserIds = [...new Set(userIds)]
  if (uniqueUserIds.length === 0) {
    throw new BadRequestError(
      'At least one user id is required',
      'INVALID_REQUEST_BODY'
    )
  }
  if (uniqueUserIds.length > MAX_BULK_GROUP_MEMBERS) {
    throw new BadRequestError(
      `Cannot assign more than ${MAX_BULK_GROUP_MEMBERS} users at once`,
      'BULK_LIMIT_EXCEEDED'
    )
  }

  const group = await getGroupById(fastify, groupId)
  assertCanManageSuperAdminMembership(group.code, actor.principal)
  if (group.status !== 'ACTIVE') {
    throw new BadRequestError('Group is disabled', 'GROUP_DISABLED')
  }

  const users = await findUserIdsByIds(fastify.prisma, uniqueUserIds)
  if (users.length !== uniqueUserIds.length) {
    const found = new Set(users.map((user) => user.id))
    const missing = uniqueUserIds.filter((id) => !found.has(id))
    throw new NotFoundError(
      `User not found: ${missing.join(', ')}`,
      'USER_NOT_FOUND'
    )
  }

  const customerUsers = users.filter((u) => u.userType === 'CUSTOMER')
  if (customerUsers.length > 0) {
    throw new BadRequestError(
      'Customer accounts cannot be assigned to internal access groups. Promote user to ADMIN first.',
      'CUSTOMER_GROUP_ASSIGNMENT_FORBIDDEN'
    )
  }

  const existing = await findGroupMemberUserIds(
    fastify.prisma,
    groupId,
    uniqueUserIds
  )
  const existingIds = new Set(existing.map((membership) => membership.userId))
  const toAdd = uniqueUserIds.filter((userId) => !existingIds.has(userId))

  if (toAdd.length > 0) {
    await fastify.prisma.$transaction(async (tx) => {
      await createUserGroupMembers(
        tx,
        toAdd.map((userId) => ({
          userId,
          groupId,
          assignedBy: actor.userId
        }))
      )
      await recordAuditEvents(
        tx,
        toAdd.map((userId) =>
          membershipAudit(actor, 'GROUP_MEMBER_ADDED', userId, group)
        )
      )
    })
    for (const id of toAdd) {
      invalidatePrincipalCache(id)
    }
  }

  const added =
    toAdd.length === 0
      ? []
      : await findGroupMembersByUserIds(fastify.prisma, groupId, toAdd)

  fastify.log.info(
    {
      groupId,
      groupCode: group.code,
      addedCount: toAdd.length,
      skippedCount: existingIds.size,
      actorId: actor.userId
    },
    'group members bulk assigned'
  )

  return {
    added: added.map(toGroupMemberOut),
    skippedUserIds: [...existingIds].sort()
  }
}

export async function assignUserToGroup(
  fastify: FastifyInstance,
  userId: string,
  groupId: string,
  actor: RequestActor
): Promise<EffectiveAccess> {
  const user = await findUserById(fastify.prisma, userId)
  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }

  if (user.userType === 'CUSTOMER') {
    throw new BadRequestError(
      'Customer accounts cannot be assigned to internal access groups. Promote user to ADMIN first.',
      'CUSTOMER_GROUP_ASSIGNMENT_FORBIDDEN'
    )
  }

  const group = await getGroupById(fastify, groupId)
  assertCanManageSuperAdminMembership(group.code, actor.principal)
  if (group.status !== 'ACTIVE') {
    throw new BadRequestError('Group is disabled', 'GROUP_DISABLED')
  }

  try {
    await fastify.prisma.$transaction(async (tx) => {
      await createUserGroupMember(tx, {
        userId,
        groupId: group.id,
        assignedBy: actor.userId
      })
      await recordAuditEvent(
        tx,
        membershipAudit(actor, 'GROUP_MEMBER_ADDED', userId, group)
      )
    })
    invalidatePrincipalCache(userId)
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new BadRequestError(
        'User is already a member of this group',
        'MEMBERSHIP_EXISTS'
      )
    }
    throw error
  }

  fastify.log.info(
    { userId, groupId: group.id, groupCode: group.code, actorId: actor.userId },
    'user group assigned'
  )
  return getEffectiveAccessForUser(fastify, userId)
}

export async function revokeUserGroupMembership(
  fastify: FastifyInstance,
  userId: string,
  groupId: string,
  actor: RequestActor
): Promise<EffectiveAccess> {
  const group = await findUserGroupById(fastify.prisma, groupId)
  if (!group) {
    throw new NotFoundError('Group not found', 'GROUP_NOT_FOUND')
  }
  assertCanManageSuperAdminMembership(group.code, actor.principal)
  await assertCanRevokeSuperAdminMembership(fastify, userId, group.code)

  await fastify.prisma.$transaction(async (tx) => {
    const result = await deleteUserGroupMember(tx, userId, group.id)
    if (result.count === 0) {
      throw new NotFoundError(
        'Group membership not found',
        'MEMBERSHIP_NOT_FOUND'
      )
    }
    await recordAuditEvent(
      tx,
      membershipAudit(actor, 'GROUP_MEMBER_REMOVED', userId, group)
    )
  })
  invalidatePrincipalCache(userId)

  fastify.log.info(
    { userId, groupId: group.id, groupCode: group.code, actorId: actor.userId },
    'user group revoked'
  )
  return getEffectiveAccessForUser(fastify, userId)
}
