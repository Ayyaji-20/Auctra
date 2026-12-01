import type { Prisma, PrismaClient } from '@prisma/client'
import type { z } from 'zod'
import type { DbClient } from '../../infra/db'
import {
  completeClaimedIdempotencyRecord,
  completeInProgressIdempotency,
  createCompletedIdempotency,
  createInProgressIdempotency,
  findIdempotencyRecord,
  findIdempotencyRecordOrThrow,
  takeoverExpiredIdempotencyLock
} from '../../dao/idempotencyRecord.dao'
import {
  ConflictError,
  identicalRequestInProgressError
} from '../../http/errors'
import {
  IDEMPOTENCY_LOCK_MS,
  IDEMPOTENCY_RETENTION_DAYS
} from '../../lib/idempotency'

/** One scraper call: who sent it, to which endpoint, under which key, and its body hash. */
export type IdempotencyRequest = {
  scraperId: string
  endpointKey: string
  idempotencyKey: string
  requestHash: string
}

type StoredRecord = {
  requestHash: string
  responseBody: Prisma.JsonValue | null
}

export type IdempotencyRecordRow = StoredRecord & {
  id: string
  state: string
  lockedUntil: Date | null
}

export function idempotencyExpiry(): Date {
  const expiresAt = new Date()
  expiresAt.setUTCDate(expiresAt.getUTCDate() + IDEMPOTENCY_RETENTION_DAYS)
  return expiresAt
}

export function idempotencyLockUntil(): Date {
  return new Date(Date.now() + IDEMPOTENCY_LOCK_MS)
}

export function assertSameRequest(
  storedHash: string,
  requestHash: string
): void {
  if (storedHash !== requestHash) {
    throw new ConflictError(
      'Idempotency key was already used with a different request',
      'IDEMPOTENCY_KEY_REUSED'
    )
  }
}

export function parseStoredResponse<T>(
  schema: z.ZodType<T>,
  body: Prisma.JsonValue | null
): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new ConflictError(
      'Idempotency record is missing a valid replay response',
      'IDEMPOTENCY_KEY_REUSED'
    )
  }
  return parsed.data
}

export function completedReplay<T>(
  schema: z.ZodType<T>,
  record: StoredRecord,
  requestHash: string
): T {
  assertSameRequest(record.requestHash, requestHash)
  return parseStoredResponse(schema, record.responseBody)
}

/** The stored response when this key was already answered; null otherwise. */
export async function findCompletedReplay<T>(
  db: DbClient,
  request: IdempotencyRequest,
  schema: z.ZodType<T>
): Promise<T | null> {
  const record = await findIdempotencyRecord(db, request)
  if (record?.state !== 'COMPLETED') {
    return null
  }
  return completedReplay(schema, record, request.requestHash)
}

/** Like findCompletedReplay, and also rejects a key still in progress for a different request. */
export async function checkIdempotencyKey<T>(
  db: DbClient,
  request: IdempotencyRequest,
  schema: z.ZodType<T>
): Promise<T | null> {
  const record = await findIdempotencyRecord(db, request)
  if (!record) {
    return null
  }
  if (record.state === 'COMPLETED') {
    return completedReplay(schema, record, request.requestHash)
  }
  assertSameRequest(record.requestHash, request.requestHash)
  return null
}

/**
 * The request was already applied (by an earlier call or a parallel one):
 * remember the response under this key and answer 200 "replay".
 */
export async function recordReplayResponse<T extends Prisma.InputJsonValue>(
  prisma: PrismaClient,
  request: IdempotencyRequest,
  response: T
): Promise<{ data: T; statusCode: 200 }> {
  await prisma.$transaction((tx) =>
    persistCompletedIdempotency(tx, request, response, 200)
  )
  return { data: response, statusCode: 200 }
}

const CONCURRENT_RECOVERY_ATTEMPTS = 80
const CONCURRENT_RECOVERY_DELAY_MS = 50

/**
 * A parallel request with the same key is still running. Poll until `check`
 * returns a result (null = keep waiting), for up to ~4 seconds.
 */
export async function waitForConcurrentRequest<T>(
  check: () => Promise<T | null>
): Promise<T> {
  for (let attempt = 0; attempt < CONCURRENT_RECOVERY_ATTEMPTS; attempt++) {
    const result = await check()
    if (result) {
      return result
    }
    if (attempt < CONCURRENT_RECOVERY_ATTEMPTS - 1) {
      await new Promise((resolve) =>
        setTimeout(resolve, CONCURRENT_RECOVERY_DELAY_MS)
      )
    }
  }
  throw identicalRequestInProgressError()
}

export async function persistCompletedIdempotency(
  tx: DbClient,
  request: IdempotencyRequest,
  response: Prisma.InputJsonValue,
  statusCode: 200 | 201
) {
  const stored = {
    ...request,
    responseStatus: statusCode,
    responseBody: response,
    expiresAt: idempotencyExpiry()
  }
  const inserted = await createCompletedIdempotency(tx, stored)
  if (inserted.count === 1) {
    return
  }

  const existing = await findIdempotencyRecordOrThrow(tx, request)
  assertSameRequest(existing.requestHash, request.requestHash)
  if (existing.state === 'COMPLETED') {
    return
  }

  const completed = await completeInProgressIdempotency(tx, stored)
  if (completed.count !== 1) {
    throw new ConflictError(
      'Concurrent write conflict',
      'CONCURRENT_WRITE_CONFLICT',
      true
    )
  }
}

export async function completeClaimedIdempotency(
  tx: DbClient,
  claimed: { id: string; requestHash: string },
  response: Prisma.InputJsonValue,
  statusCode: 200 | 201
): Promise<void> {
  const completed = await completeClaimedIdempotencyRecord(tx, {
    id: claimed.id,
    requestHash: claimed.requestHash,
    responseStatus: statusCode,
    responseBody: response
  })
  if (completed.count !== 1) {
    throw new ConflictError(
      'Idempotency ownership was lost',
      'CONCURRENT_WRITE_CONFLICT',
      true
    )
  }
}

/**
 * Claims the key for this request (IN_PROGRESS with a short lock), or takes over
 * an expired lock left by a crashed identical request. Any other state throws.
 */
export async function beginInProgressIdempotency(
  tx: DbClient,
  request: IdempotencyRequest
): Promise<IdempotencyRecordRow> {
  const lockedUntil = idempotencyLockUntil()
  const inserted = await createInProgressIdempotency(tx, {
    ...request,
    lockedUntil,
    expiresAt: idempotencyExpiry()
  })
  if (inserted.count === 1) {
    return findIdempotencyRecordOrThrow(tx, request)
  }

  const existing = await findIdempotencyRecordOrThrow(tx, request)
  if (existing.state === 'COMPLETED') {
    throw new ConflictError(
      'Idempotency request is already completed',
      'IDEMPOTENCY_ALREADY_COMPLETED',
      true
    )
  }
  assertSameRequest(existing.requestHash, request.requestHash)
  if (!existing.lockedUntil || existing.lockedUntil > new Date()) {
    throw identicalRequestInProgressError()
  }

  const takeover = await takeoverExpiredIdempotencyLock(tx, {
    ...request,
    lockedUntil,
    expiresAt: idempotencyExpiry(),
    previousLockedUntil: existing.lockedUntil
  })
  if (takeover.count !== 1) {
    throw new ConflictError(
      'Concurrent write conflict',
      'CONCURRENT_WRITE_CONFLICT',
      true
    )
  }

  return { ...existing, lockedUntil }
}
