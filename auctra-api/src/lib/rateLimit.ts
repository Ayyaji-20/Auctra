import type { FastifyInstance, FastifyRequest } from 'fastify'
import { env } from '../config/env'
import type { DbClient } from '../infra/db'
import {
  createAuthRateLimitBucket,
  deleteAllAuthRateLimitBuckets,
  deleteAuthRateLimitBucket,
  deleteExpiredAuthRateLimitBucket,
  findAuthRateLimitBucket,
  incrementActiveAuthRateLimitBucket,
  resetExpiredAuthRateLimitBucket
} from '../dao/authRateLimitBucket.dao'
import { RateLimitError } from '../http/errors'
import { isPrismaUniqueConstraintError } from '../infra/prismaErrors'

/**
 * Fixed-window counters stored in Postgres (auth_rate_limit_buckets), so limits hold
 * across API instances. Two users: failed credential attempts and anonymous public search.
 */

const RECORD_HIT_ATTEMPTS = 3

function assertValidKey(key: string): void {
  if (key.length > 255) {
    throw new Error('Rate-limit key exceeds 255 characters')
  }
}

export async function isRateLimited(
  db: DbClient,
  key: string,
  max: number
): Promise<boolean> {
  assertValidKey(key)
  const now = new Date()
  const bucket = await findAuthRateLimitBucket(db, key)
  if (!bucket || bucket.windowEndsAt <= now) {
    if (bucket?.expiresAt && bucket.expiresAt <= now) {
      await deleteExpiredAuthRateLimitBucket(db, key, now)
    }
    return false
  }
  return bucket.count >= max
}

export async function recordRateLimitHit(
  db: DbClient,
  key: string,
  durationMs: number
): Promise<void> {
  assertValidKey(key)

  for (let attempt = 0; attempt < RECORD_HIT_ATTEMPTS; attempt++) {
    const now = new Date()
    const windowEndsAt = new Date(now.getTime() + durationMs)
    const window = {
      windowStartedAt: now,
      windowEndsAt,
      expiresAt: windowEndsAt
    }

    try {
      await createAuthRateLimitBucket(db, {
        key,
        count: 1,
        ...window
      })
      return
    } catch (error) {
      if (!isPrismaUniqueConstraintError(error)) {
        throw error
      }
    }

    const reset = await resetExpiredAuthRateLimitBucket(db, key, now, window)
    if (reset.count > 0) {
      return
    }

    const incremented = await incrementActiveAuthRateLimitBucket(db, key, now)
    if (incremented.count > 0) {
      return
    }
  }

  throw new Error('Failed to record rate-limit hit')
}

export async function clearRateLimitKey(
  db: DbClient,
  key: string
): Promise<void> {
  assertValidKey(key)
  await deleteAuthRateLimitBucket(db, key)
}

export async function resetAllRateLimitKeys(db: DbClient): Promise<void> {
  await deleteAllAuthRateLimitBuckets(db)
}

// Failed scraper/human credential attempts, keyed by ip:keyId.

export async function isAuthRateLimited(
  db: DbClient,
  key: string
): Promise<boolean> {
  return isRateLimited(db, key, env.AUTH_FAILURE_MAX)
}

export async function recordAuthFailure(
  db: DbClient,
  key: string
): Promise<void> {
  await recordRateLimitHit(db, key, env.AUTH_FAILURE_WINDOW_MS)
}

export async function clearAuthFailures(
  db: DbClient,
  key: string
): Promise<void> {
  await clearRateLimitKey(db, key)
}

export async function resetAuthRateLimits(db: DbClient): Promise<void> {
  await resetAllRateLimitKeys(db)
}

// Anonymous public discovery requests, keyed by ip.

export function publicDiscoveryRateLimitKey(ip: string): string {
  return `public-discovery:${ip}`
}

export async function enforcePublicDiscoveryRateLimit(
  fastify: FastifyInstance,
  request: FastifyRequest
): Promise<void> {
  if (!env.PUBLIC_DISCOVERY_RATE_LIMIT_ENABLED) {
    return
  }
  const key = publicDiscoveryRateLimitKey(request.ip)
  if (
    await isRateLimited(
      fastify.prisma,
      key,
      env.PUBLIC_DISCOVERY_RATE_LIMIT_MAX
    )
  ) {
    throw new RateLimitError('Too many public discovery requests')
  }
  await recordRateLimitHit(
    fastify.prisma,
    key,
    env.PUBLIC_DISCOVERY_RATE_LIMIT_WINDOW_MS
  )
}
