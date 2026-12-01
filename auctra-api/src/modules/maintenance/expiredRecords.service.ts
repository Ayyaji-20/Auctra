import type { PrismaClient } from '@prisma/client'
import {
  deleteEmailVerificationTokens,
  deleteExpiredRateLimitBuckets,
  deleteHumanSessions,
  deleteIdempotencyRecords,
  deleteOtpRequests,
  deletePasswordResetTokens,
  findExpiredEmailVerificationTokenIds,
  findExpiredHumanSessionIds,
  findExpiredIdempotencyRecordIds,
  findExpiredOtpRequestIds,
  findExpiredPasswordResetTokenIds,
  findExpiredRateLimitBucketKeys
} from '../../dao/expiredRecords.dao'

const BATCH_SIZE = 1_000
const DAY_MS = 24 * 60 * 60 * 1000

type Sweep = {
  name: string
  /** Rows expired before `now - graceMs` are deleted. */
  graceMs: number
  findIds(db: PrismaClient, before: Date, take: number): Promise<string[]>
  deleteIds(
    db: PrismaClient,
    ids: string[],
    before: Date
  ): Promise<{ count: number }>
}

/**
 * Expired sessions are kept 30 days for support questions ("why was I logged out");
 * single-use tokens a day; rate-limit buckets and idempotency records have no use
 * after expiry (idempotency `expiresAt` is already the 30-day replay window).
 */
const SWEEPS: Sweep[] = [
  {
    name: 'human_sessions',
    graceMs: 30 * DAY_MS,
    findIds: findExpiredHumanSessionIds,
    deleteIds: deleteHumanSessions
  },
  {
    name: 'password_reset_tokens',
    graceMs: DAY_MS,
    findIds: findExpiredPasswordResetTokenIds,
    deleteIds: deletePasswordResetTokens
  },
  {
    name: 'email_verification_tokens',
    graceMs: DAY_MS,
    findIds: findExpiredEmailVerificationTokenIds,
    deleteIds: deleteEmailVerificationTokens
  },
  {
    name: 'auth_rate_limit_buckets',
    graceMs: 0,
    findIds: findExpiredRateLimitBucketKeys,
    deleteIds: deleteExpiredRateLimitBuckets
  },
  {
    name: 'idempotency_records',
    graceMs: 0,
    findIds: findExpiredIdempotencyRecordIds,
    deleteIds: deleteIdempotencyRecords
  },
  {
    name: 'otp_requests',
    graceMs: 0,
    findIds: findExpiredOtpRequestIds,
    deleteIds: deleteOtpRequests
  }
]

/** Deletes expired rows in batches so no single statement locks a large range. */
export async function deleteExpiredRecords(
  db: PrismaClient,
  now = new Date()
): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {}
  for (const sweep of SWEEPS) {
    const before = new Date(now.getTime() - sweep.graceMs)
    let total = 0
    for (;;) {
      const ids = await sweep.findIds(db, before, BATCH_SIZE)
      if (ids.length === 0) {
        break
      }
      total += (await sweep.deleteIds(db, ids, before)).count
      if (ids.length < BATCH_SIZE) {
        break
      }
    }
    deleted[sweep.name] = total
  }
  return deleted
}
