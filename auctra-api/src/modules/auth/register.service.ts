import type { FastifyInstance } from 'fastify'
import { BadRequestError, ConflictError } from '../../http/errors'
import {
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure
} from '../../lib/rateLimit'
import { hashSecret } from '../../lib/scraperCredential'
import type {
  RegisterInput,
  RegisterOut
} from '../../interfaces/auth.interface'
import { createUser, findUserByEmail } from '../../dao/user.dao'
import { issueAndSendEmailVerification } from './emailVerification.service'

function registerRateLimitKey(ip: string, email: string): string {
  return `register:${ip}:${email.trim().toLowerCase()}`
}

export async function registerHuman(
  fastify: FastifyInstance,
  input: RegisterInput,
  ip: string
): Promise<RegisterOut> {
  const email = input.email.trim().toLowerCase()
  const rateLimitKey = registerRateLimitKey(ip, email)

  if (await isAuthRateLimited(fastify.prisma, rateLimitKey)) {
    throw new BadRequestError('Too many requests', 'RATE_LIMITED')
  }

  const existing = await findUserByEmail(fastify.prisma, email)
  if (existing) {
    await recordAuthFailure(fastify.prisma, rateLimitKey)
    throw new ConflictError('Email already registered', 'EMAIL_EXISTS')
  }

  const passwordHash = await hashSecret(input.password)
  const user = await createUser(fastify.prisma, {
    email,
    displayName: input.displayName.trim(),
    passwordHash,
    userType: 'CUSTOMER',
    isEmailVerified: false
  })

  await clearAuthFailures(fastify.prisma, rateLimitKey)
  fastify.log.info({ userId: user.id }, 'user registered as CUSTOMER')

  // Dispatch email verification asynchronously so registration completes without blocking on SES
  issueAndSendEmailVerification(fastify, {
    id: user.id,
    email: user.email ?? email,
    displayName: user.displayName ?? input.displayName.trim()
  }).catch((err) => {
    fastify.log.error(
      { err, userId: user.id },
      'background email verification failed'
    )
  })

  return {
    id: user.id,
    email: user.email ?? email,
    displayName: user.displayName ?? input.displayName.trim(),
    isEmailVerified: user.isEmailVerified
  }
}
