import type { FastifyInstance } from 'fastify'
import { RateLimitError, UnauthorizedError } from '../../http/errors'
import {
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure
} from '../../lib/rateLimit'
import { verifySecretWithTimingProtection } from '../../lib/scraperCredential'
import type {
  AuthTokensOut,
  LoginInput,
  LogoutInput,
  RefreshInput
} from '../../interfaces/auth.interface'
import { findUserByEmail, updateUserById } from '../../dao/user.dao'
import {
  createSessionWithTokens,
  revokeSessionByRefreshToken,
  rotateRefreshSession
} from './session.service'

const INVALID_LOGIN_MESSAGE = 'Invalid email or password'

function loginRateLimitKey(ip: string, email: string): string {
  return `login:${ip}:${email.trim().toLowerCase()}`
}

export async function loginHuman(
  fastify: FastifyInstance,
  input: LoginInput,
  ip: string
): Promise<AuthTokensOut> {
  const email = input.email.trim().toLowerCase()
  const rateLimitKey = loginRateLimitKey(ip, email)

  if (await isAuthRateLimited(fastify.prisma, rateLimitKey)) {
    throw new RateLimitError('Too many requests', 'RATE_LIMITED')
  }

  const user = await findUserByEmail(fastify.prisma, email)
  const passwordValid = await verifySecretWithTimingProtection(
    input.password,
    user?.passwordHash
  )

  if (!user || !passwordValid || user.status !== 'ACTIVE') {
    await recordAuthFailure(fastify.prisma, rateLimitKey)
    throw new UnauthorizedError(INVALID_LOGIN_MESSAGE)
  }

  await clearAuthFailures(fastify.prisma, rateLimitKey)

  const tokens = await createSessionWithTokens(fastify.prisma, user.id)

  await updateUserById(fastify.prisma, user.id, { lastLoginAt: new Date() })

  return tokens
}

export async function refreshHumanSession(
  fastify: FastifyInstance,
  input: RefreshInput,
  ip: string
): Promise<AuthTokensOut> {
  const rateLimitKey = `refresh:${ip}`
  if (await isAuthRateLimited(fastify.prisma, rateLimitKey)) {
    throw new RateLimitError('Too many requests', 'RATE_LIMITED')
  }

  const result = await rotateRefreshSession(fastify.prisma, input.refreshToken)

  if (!result.ok) {
    await recordAuthFailure(fastify.prisma, rateLimitKey)
    throw new UnauthorizedError('Authentication required')
  }

  await clearAuthFailures(fastify.prisma, rateLimitKey)
  return result.tokens
}

export async function logoutHuman(
  fastify: FastifyInstance,
  input: LogoutInput
): Promise<{ revoked: boolean }> {
  const revoked = await revokeSessionByRefreshToken(
    fastify.prisma,
    input.refreshToken
  )
  return { revoked }
}
