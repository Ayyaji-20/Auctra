import type { FastifyRequest } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import { getAuthConfig } from '../../config/auth'
import { parseHumanBearerToken, verifyAccessToken } from '../../lib/accessToken'
import type { Principal } from '../../lib/principal'
import { findHumanSessionAuthById } from '../../dao/humanSession.dao'
import { resolvePrincipal } from './auth.service'

export async function resolveHumanPrincipalFromRequest(
  prisma: PrismaClient,
  request: FastifyRequest
): Promise<Principal | null> {
  const authorization =
    typeof request.headers.authorization === 'string'
      ? request.headers.authorization
      : undefined
  const accessToken = parseHumanBearerToken(authorization)
  if (!accessToken) {
    return null
  }

  const { signingSecret } = getAuthConfig()
  const payload = verifyAccessToken(accessToken, signingSecret)
  if (!payload) {
    return null
  }

  const session = await findHumanSessionAuthById(prisma, payload.sid)

  if (
    !session ||
    session.status !== 'ACTIVE' ||
    session.expiresAt <= new Date() ||
    session.userId !== payload.sub
  ) {
    return null
  }

  return resolvePrincipal(prisma, payload.sub)
}
