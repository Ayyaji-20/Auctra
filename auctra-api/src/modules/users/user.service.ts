import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import {
  BadRequestError,
  ConflictError,
  NotFoundError
} from '../../http/errors'
import { hashSecret } from '../../lib/scraperCredential'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'
import { revokeAllUserSessions } from '../auth/session.service'
import { invalidatePrincipalCache } from '../auth/principalCache'
import { humanAuditEvent, recordAuditEvent } from '../audit/audit.service'
import type { RequestActor } from '../../http/actor'
import type {
  CreateUserInput,
  UpdateUserInput,
  UserDetailOut,
  UserOut
} from '../../interfaces/user.interface'
import {
  assertCanDisableSuperAdminUser,
  assertCanManageSuperAdminMembership,
  computeEffectiveAccess,
  getEffectiveAccessForUser
} from '../access/membership.service'
import {
  createUser as insertUser,
  findManyUsersWithMemberships,
  findUserByEmail,
  findUserById,
  findUserByIdWithMemberships,
  updateUserByIdAndVersion,
  updateUserStatusByIdVersionFrom
} from '../../dao/user.dao'
import {
  countGroupsForUser,
  createUserGroupMembers
} from '../../dao/userGroupMember.dao'
import { findUserGroupsByIds } from '../../dao/userGroup.dao'

function toOut(
  user: {
    id: string
    email: string | null
    phone: string | null
    displayName: string | null
    status: string
    userType: 'CUSTOMER' | 'ADMIN'
    isEmailVerified: boolean
    isPhoneVerified?: boolean
    emailVerifiedAt?: Date | null
    phoneVerifiedAt?: Date | null
    version: number
    createdAt: Date
    updatedAt: Date
  },
  groupCodes: string[]
): UserOut {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    displayName: user.displayName,
    status: user.status,
    userType: user.userType,
    isEmailVerified: user.isEmailVerified,
    isPhoneVerified: user.isPhoneVerified,
    emailVerifiedAt: user.emailVerifiedAt
      ? user.emailVerifiedAt.toISOString()
      : null,
    phoneVerifiedAt: user.phoneVerifiedAt
      ? user.phoneVerifiedAt.toISOString()
      : null,
    version: user.version,
    groupCodes,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString()
  }
}

async function loadUserWithMemberships(fastify: FastifyInstance, id: string) {
  const user = await findUserByIdWithMemberships(fastify.prisma, id)
  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }
  return user
}

export async function listUsers(
  fastify: FastifyInstance
): Promise<{ items: UserOut[] }> {
  const users = await findManyUsersWithMemberships(fastify.prisma)
  return {
    items: users.map((user) => {
      const { groupCodes } = computeEffectiveAccess(user.groupMemberships)
      return toOut(user, groupCodes)
    })
  }
}

export async function getUserDetail(
  fastify: FastifyInstance,
  id: string
): Promise<UserDetailOut> {
  const user = await loadUserWithMemberships(fastify, id)
  const access = computeEffectiveAccess(user.groupMemberships)
  return {
    ...toOut(user, access.groupCodes),
    effectivePermissions: access.effectivePermissions
  }
}

export async function createUser(
  fastify: FastifyInstance,
  input: CreateUserInput,
  actor: RequestActor
): Promise<UserDetailOut> {
  const email = input.email.trim().toLowerCase()
  if (!email.includes('@')) {
    throw new BadRequestError('Invalid email', 'INVALID_EMAIL')
  }

  if (input.password.length < 8) {
    throw new BadRequestError(
      'Use a password with at least 8 characters',
      'INVALID_PASSWORD'
    )
  }

  const existing = await findUserByEmail(fastify.prisma, email)
  if (existing) {
    throw new ConflictError('Email already registered', 'EMAIL_EXISTS')
  }

  const passwordHash = await hashSecret(input.password)

  const userType = input.userType ?? 'ADMIN'
  const isEmailVerified = input.isEmailVerified ?? userType === 'ADMIN'
  const emailVerifiedAt = isEmailVerified ? new Date() : null

  const groupIds = [...new Set(input.groupIds ?? [])]
  if (userType === 'CUSTOMER' && groupIds.length > 0) {
    throw new BadRequestError(
      'Customer accounts cannot be assigned to internal access groups. Promote user to ADMIN first.',
      'CUSTOMER_GROUP_ASSIGNMENT_FORBIDDEN'
    )
  }
  let userId: string
  try {
    userId = await fastify.prisma.$transaction(async (tx) => {
      const groups = await findUserGroupsByIds(tx, groupIds)
      if (groups.length !== groupIds.length) {
        throw new NotFoundError('Group not found', 'GROUP_NOT_FOUND')
      }
      const disabled = groups.find((group) => group.status !== 'ACTIVE')
      if (disabled) {
        throw new BadRequestError('Group is disabled', 'GROUP_DISABLED')
      }
      for (const group of groups) {
        assertCanManageSuperAdminMembership(group.code, actor.principal)
      }

      const user = await insertUser(tx, {
        email,
        displayName: input.displayName.trim(),
        passwordHash,
        userType,
        isEmailVerified,
        emailVerifiedAt
      })
      if (groups.length > 0) {
        await createUserGroupMembers(
          tx,
          groups.map((group) => ({
            userId: user.id,
            groupId: group.id,
            assignedBy: actor.userId
          }))
        )
      }
      await recordAuditEvent(
        tx,
        humanAuditEvent(actor, {
          action: 'USER_CREATED',
          targetType: 'user',
          targetId: user.id,
          afterData: {
            email,
            displayName: user.displayName,
            userType,
            isEmailVerified,
            groupCodes: groups.map((group) => group.code)
          }
        })
      )
      return user.id
    })
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError('Email already registered', 'EMAIL_EXISTS')
    }
    throw error
  }

  fastify.log.info({ userId, actorId: actor.userId }, 'user created')
  return getUserDetail(fastify, userId)
}

export async function updateUser(
  fastify: FastifyInstance,
  id: string,
  input: UpdateUserInput,
  actor: RequestActor
): Promise<UserDetailOut> {
  const current = await findUserById(fastify.prisma, id)
  if (!current) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }
  if (current.version !== input.version) {
    throw new ConflictError('User version conflict', 'VERSION_CONFLICT')
  }

  const email =
    input.email === undefined ? current.email : input.email.trim().toLowerCase()
  if (input.email !== undefined && (!email || !email.includes('@'))) {
    throw new BadRequestError('Invalid email', 'INVALID_EMAIL')
  }
  if (input.email !== undefined && email && email !== current.email) {
    const existing = await findUserByEmail(fastify.prisma, email)
    if (existing) {
      throw new ConflictError('Email already registered', 'EMAIL_EXISTS')
    }
  }

  const displayName =
    input.displayName === undefined
      ? current.displayName
      : input.displayName.trim()
  if (!displayName) {
    throw new BadRequestError(
      'Display name is required',
      'INVALID_DISPLAY_NAME'
    )
  }

  try {
    const updateData: Prisma.UserUpdateInput = {
      email,
      displayName,
      version: { increment: 1 }
    }
    if (input.userType !== undefined) {
      if (input.userType === 'CUSTOMER') {
        const membershipCount = await countGroupsForUser(fastify.prisma, id)
        if (membershipCount > 0) {
          throw new BadRequestError(
            'Cannot change userType to CUSTOMER while user belongs to access groups. Remove all group memberships first.',
            'CUSTOMER_CANNOT_HAVE_GROUP_MEMBERSHIPS'
          )
        }
      }
      updateData.userType = input.userType
    }
    if (input.isEmailVerified !== undefined) {
      updateData.isEmailVerified = input.isEmailVerified
      updateData.emailVerifiedAt = input.isEmailVerified ? new Date() : null
    }

    await fastify.prisma.$transaction(async (tx) => {
      const updated = await updateUserByIdAndVersion(
        tx,
        id,
        input.version,
        updateData
      )
      if (updated.count !== 1) {
        throw new ConflictError('User version conflict', 'VERSION_CONFLICT')
      }
      await recordAuditEvent(
        tx,
        humanAuditEvent(actor, {
          action: 'USER_UPDATED',
          targetType: 'user',
          targetId: id,
          beforeData: userAuditFields(current),
          afterData: userAuditFields({
            email,
            displayName,
            userType: input.userType ?? current.userType,
            isEmailVerified: input.isEmailVerified ?? current.isEmailVerified
          })
        })
      )
    })
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError('Email already registered', 'EMAIL_EXISTS')
    }
    throw error
  }

  invalidatePrincipalCache(id)
  fastify.log.info({ userId: id, actorId: actor.userId }, 'user updated')
  return getUserDetail(fastify, id)
}

export async function disableUser(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actor: RequestActor
): Promise<UserDetailOut> {
  await assertCanDisableSuperAdminUser(fastify, id)
  return transitionUser(fastify, id, version, actor, 'ACTIVE', 'DISABLED')
}

export async function enableUser(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actor: RequestActor
): Promise<UserDetailOut> {
  return transitionUser(fastify, id, version, actor, 'DISABLED', 'ACTIVE')
}

/** Disabling also signs the user out everywhere. */
async function transitionUser(
  fastify: FastifyInstance,
  id: string,
  version: number,
  actor: RequestActor,
  from: 'ACTIVE' | 'DISABLED',
  to: 'ACTIVE' | 'DISABLED'
): Promise<UserDetailOut> {
  await fastify.prisma.$transaction(async (tx) => {
    const updated = await updateUserStatusByIdVersionFrom(
      tx,
      id,
      version,
      from,
      to
    )
    if (updated.count !== 1) {
      const current = await findUserById(tx, id)
      if (!current) {
        throw new NotFoundError('User not found', 'USER_NOT_FOUND')
      }
      if (current.version !== version) {
        throw new ConflictError('User version conflict', 'VERSION_CONFLICT')
      }
      throw new ConflictError(
        `User cannot transition from ${current.status} to ${to}`,
        'USER_STATE_CONFLICT'
      )
    }
    if (to === 'DISABLED') {
      await revokeAllUserSessions(tx, id)
    }
    await recordAuditEvent(
      tx,
      humanAuditEvent(actor, {
        action: to === 'DISABLED' ? 'USER_DISABLED' : 'USER_ENABLED',
        targetType: 'user',
        targetId: id,
        beforeData: { status: from },
        afterData: { status: to }
      })
    )
  })
  invalidatePrincipalCache(id)
  fastify.log.info(
    { userId: id, from, to, actorId: actor.userId },
    'user status changed'
  )
  return getUserDetail(fastify, id)
}

function userAuditFields(user: {
  email: string | null
  displayName: string | null
  userType: string
  isEmailVerified: boolean
}) {
  return {
    email: user.email,
    displayName: user.displayName,
    userType: user.userType,
    isEmailVerified: user.isEmailVerified
  }
}

export { getEffectiveAccessForUser }
