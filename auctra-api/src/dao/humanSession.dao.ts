import type { DbClient } from '../infra/db'

export async function createHumanSession(
  db: DbClient,
  data: {
    userId: string
    refreshTokenHash: string
    expiresAt: Date
    rotatedFromId?: string
  }
) {
  return db.humanSession.create({ data })
}

export async function findHumanSessionByRefreshTokenHash(
  db: DbClient,
  refreshTokenHash: string
) {
  return db.humanSession.findUnique({ where: { refreshTokenHash } })
}

export async function findHumanSessionAuthById(db: DbClient, id: string) {
  return db.humanSession.findUnique({
    where: { id },
    select: { id: true, userId: true, status: true, expiresAt: true }
  })
}

export async function updateHumanSessionById(
  db: DbClient,
  id: string,
  data: { status: 'REVOKED'; revokedAt: Date }
) {
  return db.humanSession.update({ where: { id }, data })
}

export async function revokeActiveSessionsForUser(
  db: DbClient,
  userId: string
) {
  const now = new Date()
  return db.humanSession.updateMany({
    where: { userId, status: 'ACTIVE' },
    data: { status: 'REVOKED', revokedAt: now }
  })
}

export async function expireActiveSessionIfPast(
  db: DbClient,
  id: string,
  now: Date
) {
  return db.humanSession.updateMany({
    where: { id, status: 'ACTIVE', expiresAt: { lte: now } },
    data: { status: 'EXPIRED' }
  })
}

export async function consumeActiveRefreshSession(
  db: DbClient,
  id: string,
  now: Date
) {
  return db.humanSession.updateMany({
    where: {
      id,
      status: 'ACTIVE',
      expiresAt: { gt: now },
      lastUsedAt: null,
      revokedAt: null
    },
    data: {
      status: 'REVOKED',
      revokedAt: now,
      lastUsedAt: now
    }
  })
}
