import type { FastifyInstance } from 'fastify'
import { NotFoundError, UnauthorizedError } from '../../http/errors'
import {
  hashSecret,
  verifySecretWithTimingProtection
} from '../../lib/scraperCredential'
import { findUserById, updateUserById } from '../../dao/user.dao'
import { revokeAllUserSessions } from './session.service'

const INCORRECT_PASSWORD_MESSAGE = 'Current password is incorrect.'
const CHANGE_SUCCESS_MESSAGE = 'Your password has been changed successfully.'

export async function changeHumanPassword(
  fastify: FastifyInstance,
  userId: string,
  currentPassword: string,
  newPassword: string
): Promise<{ message: string }> {
  const user = await findUserById(fastify.prisma, userId)

  if (!user) {
    throw new NotFoundError('User not found', 'USER_NOT_FOUND')
  }

  if (user.status !== 'ACTIVE') {
    throw new UnauthorizedError('Account disabled', 'ACCOUNT_DISABLED')
  }

  if (!user.passwordHash) {
    throw new UnauthorizedError(INCORRECT_PASSWORD_MESSAGE)
  }

  const currentValid = await verifySecretWithTimingProtection(
    currentPassword,
    user.passwordHash
  )
  if (!currentValid) {
    throw new UnauthorizedError(INCORRECT_PASSWORD_MESSAGE)
  }

  const passwordHash = await hashSecret(newPassword)
  await fastify.prisma.$transaction(async (tx) => {
    await updateUserById(tx, userId, { passwordHash })
    await revokeAllUserSessions(tx, userId)
  })

  fastify.log.info({ userId }, 'password changed')
  return { message: CHANGE_SUCCESS_MESSAGE }
}
