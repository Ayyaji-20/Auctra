import type { DbClient } from '../infra/db'

/** Ids of rows past their expiry, oldest first, so deletes stay small and indexed. */
export async function findExpiredHumanSessionIds(
  db: DbClient,
  before: Date,
  take: number
): Promise<string[]> {
  const rows = await db.humanSession.findMany({
    where: { expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true },
    take
  })
  return rows.map((row) => row.id)
}

export function deleteHumanSessions(db: DbClient, ids: string[]) {
  return db.humanSession.deleteMany({ where: { id: { in: ids } } })
}

export async function findExpiredPasswordResetTokenIds(
  db: DbClient,
  before: Date,
  take: number
): Promise<string[]> {
  const rows = await db.passwordResetToken.findMany({
    where: { expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true },
    take
  })
  return rows.map((row) => row.id)
}

export function deletePasswordResetTokens(db: DbClient, ids: string[]) {
  return db.passwordResetToken.deleteMany({ where: { id: { in: ids } } })
}

export async function findExpiredEmailVerificationTokenIds(
  db: DbClient,
  before: Date,
  take: number
): Promise<string[]> {
  const rows = await db.emailVerificationToken.findMany({
    where: { expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true },
    take
  })
  return rows.map((row) => row.id)
}

export function deleteEmailVerificationTokens(db: DbClient, ids: string[]) {
  return db.emailVerificationToken.deleteMany({ where: { id: { in: ids } } })
}

export async function findExpiredRateLimitBucketKeys(
  db: DbClient,
  before: Date,
  take: number
): Promise<string[]> {
  const rows = await db.authRateLimitBucket.findMany({
    where: { expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    select: { key: true },
    take
  })
  return rows.map((row) => row.key)
}

/** Re-checks expiry so a bucket renewed after it was listed is kept. */
export function deleteExpiredRateLimitBuckets(
  db: DbClient,
  keys: string[],
  before: Date
) {
  return db.authRateLimitBucket.deleteMany({
    where: { key: { in: keys }, expiresAt: { lt: before } }
  })
}

export async function findExpiredIdempotencyRecordIds(
  db: DbClient,
  before: Date,
  take: number
): Promise<string[]> {
  const rows = await db.idempotencyRecord.findMany({
    where: { expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true },
    take
  })
  return rows.map((row) => row.id)
}

export function deleteIdempotencyRecords(db: DbClient, ids: string[]) {
  return db.idempotencyRecord.deleteMany({ where: { id: { in: ids } } })
}

export async function findExpiredOtpRequestIds(
  db: DbClient,
  before: Date,
  take: number
): Promise<string[]> {
  const rows = await db.otpRequest.findMany({
    where: { expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true },
    take
  })
  return rows.map((row) => row.id)
}

export function deleteOtpRequests(db: DbClient, ids: string[]) {
  return db.otpRequest.deleteMany({ where: { id: { in: ids } } })
}
