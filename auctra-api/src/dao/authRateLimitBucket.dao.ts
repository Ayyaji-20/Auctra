import type { DbClient } from '../infra/db'

export async function findAuthRateLimitBucket(db: DbClient, key: string) {
  return db.authRateLimitBucket.findUnique({ where: { key } })
}

export async function createAuthRateLimitBucket(
  db: DbClient,
  data: {
    key: string
    count: number
    windowStartedAt: Date
    windowEndsAt: Date
    expiresAt: Date
  }
) {
  return db.authRateLimitBucket.create({ data })
}

export async function resetExpiredAuthRateLimitBucket(
  db: DbClient,
  key: string,
  now: Date,
  window: { windowStartedAt: Date; windowEndsAt: Date; expiresAt: Date }
) {
  return db.authRateLimitBucket.updateMany({
    where: { key, windowEndsAt: { lte: now } },
    data: {
      count: 1,
      windowStartedAt: window.windowStartedAt,
      windowEndsAt: window.windowEndsAt,
      expiresAt: window.expiresAt
    }
  })
}

export async function incrementActiveAuthRateLimitBucket(
  db: DbClient,
  key: string,
  now: Date
) {
  return db.authRateLimitBucket.updateMany({
    where: { key, windowEndsAt: { gt: now } },
    data: { count: { increment: 1 } }
  })
}

export async function deleteExpiredAuthRateLimitBucket(
  db: DbClient,
  key: string,
  now: Date
) {
  return db.authRateLimitBucket.deleteMany({
    where: { key, expiresAt: { lte: now } }
  })
}

export async function deleteAuthRateLimitBucket(db: DbClient, key: string) {
  return db.authRateLimitBucket.deleteMany({ where: { key } })
}

export async function deleteAllAuthRateLimitBuckets(db: DbClient) {
  return db.authRateLimitBucket.deleteMany()
}
