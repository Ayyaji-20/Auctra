import type { DbClient } from '../infra/db'

export async function findPasswordResetTokenByHash(
  db: DbClient,
  tokenHash: string
) {
  return db.passwordResetToken.findUnique({ where: { tokenHash } })
}

export async function findPasswordResetTokenByHashWithUser(
  db: DbClient,
  tokenHash: string
) {
  return db.passwordResetToken.findUnique({
    where: { tokenHash },
    include: { user: true }
  })
}

export async function createPasswordResetToken(
  db: DbClient,
  data: {
    userId: string
    tokenHash: string
    expiresAt: Date
  }
) {
  return db.passwordResetToken.create({ data })
}

export async function consumePasswordResetToken(
  db: DbClient,
  id: string,
  now: Date
) {
  return db.passwordResetToken.updateMany({
    where: {
      id,
      usedAt: null,
      expiresAt: { gt: now }
    },
    data: { usedAt: now }
  })
}

export async function invalidateActivePasswordResetTokensForUser(
  db: DbClient,
  userId: string,
  now: Date
) {
  return db.passwordResetToken.updateMany({
    where: {
      userId,
      usedAt: null,
      expiresAt: { gt: now }
    },
    data: { usedAt: now }
  })
}
