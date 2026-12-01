import type { Prisma, PrismaClient } from '@prisma/client'
import { createHmac } from 'node:crypto'
import { getAuthConfig } from '../../config/auth'
import { issueAccessToken } from '../../lib/accessToken'
import { generateRefreshToken } from '../../lib/opaqueTokens'
import type { AuthTokensOut } from '../../interfaces/auth.interface'
import type { DbClient } from '../../infra/db'
import {
  consumeActiveRefreshSession,
  createHumanSession,
  expireActiveSessionIfPast,
  findHumanSessionByRefreshTokenHash,
  revokeActiveSessionsForUser,
  updateHumanSessionById
} from '../../dao/humanSession.dao'

type SessionDb = DbClient

export function hashRefreshToken(refreshToken: string): string {
  const { signingSecret } = getAuthConfig()
  return createHmac('sha256', signingSecret).update(refreshToken).digest('hex')
}

export async function createSessionWithTokens(
  prisma: SessionDb,
  userId: string,
  rotatedFromId?: string
): Promise<AuthTokensOut> {
  const config = getAuthConfig()
  const refreshToken = generateRefreshToken()
  const refreshTokenHash = hashRefreshToken(refreshToken)
  const expiresAt = new Date(Date.now() + config.refreshTokenTtlSeconds * 1000)

  const session = await createHumanSession(prisma, {
    userId,
    refreshTokenHash,
    expiresAt,
    rotatedFromId
  })

  const accessToken = issueAccessToken(
    {
      sub: userId,
      sid: session.id,
      ttlSeconds: config.accessTokenTtlSeconds
    },
    config.signingSecret
  )

  return {
    accessToken,
    refreshToken
  }
}

export async function revokeAllUserSessions(
  prisma: SessionDb,
  userId: string
): Promise<void> {
  await revokeActiveSessionsForUser(prisma, userId)
}

export async function revokeSessionByRefreshToken(
  prisma: PrismaClient,
  refreshToken: string
): Promise<boolean> {
  const refreshTokenHash = hashRefreshToken(refreshToken)
  const session = await findHumanSessionByRefreshTokenHash(
    prisma,
    refreshTokenHash
  )
  if (!session || session.status !== 'ACTIVE') {
    return false
  }
  await updateHumanSessionById(prisma, session.id, {
    status: 'REVOKED',
    revokedAt: new Date()
  })
  return true
}

export type RefreshResult =
  | { ok: true; tokens: AuthTokensOut }
  | { ok: false; reason: 'invalid' | 'replay' }

export async function rotateRefreshSession(
  prisma: PrismaClient,
  refreshToken: string
): Promise<RefreshResult> {
  const refreshTokenHash = hashRefreshToken(refreshToken)
  const now = new Date()

  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const session = await findHumanSessionByRefreshTokenHash(
      tx,
      refreshTokenHash
    )

    if (!session) {
      return { ok: false as const, reason: 'invalid' as const }
    }

    if (session.status === 'EXPIRED') {
      return { ok: false as const, reason: 'invalid' as const }
    }

    if (session.status === 'REVOKED') {
      return { ok: false as const, reason: 'replay' as const }
    }

    if (session.expiresAt <= now) {
      await expireActiveSessionIfPast(tx, session.id, now)
      return { ok: false as const, reason: 'invalid' as const }
    }

    const consumed = await consumeActiveRefreshSession(tx, session.id, now)
    if (consumed.count !== 1) {
      return { ok: false as const, reason: 'replay' as const }
    }

    const tokens = await createSessionWithTokens(tx, session.userId, session.id)
    return { ok: true as const, tokens }
  })
}
