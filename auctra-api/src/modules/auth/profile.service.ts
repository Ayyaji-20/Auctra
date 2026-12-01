import type { FastifyInstance } from 'fastify'
import type { Principal } from '../../lib/principal'
import { NotFoundError } from '../../http/errors'
import type { HumanProfileOut } from '../../interfaces/access.interface'
import { findUserByIdWithProfile } from '../../dao/user.dao'

export async function getHumanProfile(
  fastify: FastifyInstance,
  principal: Principal
): Promise<HumanProfileOut> {
  const user = await findUserByIdWithProfile(
    fastify.prisma,
    principal.identityId
  )

  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }

  if (user.userType === 'CUSTOMER') {
    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      displayName: user.displayName,
      status: user.status,
      userType: user.userType
    }
  }

  const activeMemberships = user.groupMemberships
    .filter((membership) => membership.group.status === 'ACTIVE')
    .sort((left, right) => left.group.code.localeCompare(right.group.code))
  const groupCodes = activeMemberships.map(
    (membership) => membership.group.code
  )
  const groups = activeMemberships.map((membership) => ({
    id: membership.group.id,
    code: membership.group.code,
    name: membership.group.name
  }))

  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    displayName: user.displayName,
    status: user.status,
    userType: user.userType,
    groupCodes,
    groups,
    permissions: [...principal.permissions].sort()
  }
}

export async function updateHumanProfile(
  fastify: FastifyInstance,
  principal: Principal,
  input: { displayName: string }
): Promise<HumanProfileOut> {
  await fastify.prisma.user.update({
    where: { id: principal.identityId },
    data: {
      displayName: input.displayName
    }
  })
  return getHumanProfile(fastify, principal)
}
