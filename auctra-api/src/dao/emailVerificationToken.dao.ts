import type { DbClient } from '../infra/db'

export async function findEmailVerificationTokenByHashWithUser(
  db: DbClient,
  tokenHash: string
) {
  return db.emailVerificationToken.findUnique({
    where: { tokenHash },
    include: { user: true }
  })
}

export async function createEmailVerificationToken(
  db: DbClient,
  data: {
    userId: string
    tokenHash: string
    expiresAt: Date
  }
) {
  return db.emailVerificationToken.create({ data })
}

export async function consumeEmailVerificationToken(
  db: DbClient,
  id: string,
  now: Date
) {
  return db.emailVerificationToken.updateMany({
    where: {
      id,
      usedAt: null,
      expiresAt: { gt: now }
    },
    data: { usedAt: now }
  })
}

export async function invalidateActiveEmailVerificationTokensForUser(
  db: DbClient,
  userId: string,
  now: Date
) {
  return db.emailVerificationToken.updateMany({
    where: {
      userId,
      usedAt: null
    },
    data: { usedAt: now }
  })
}
