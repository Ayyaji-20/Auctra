import type { Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

type IdempotencyScope = {
  scraperId: string
  endpointKey: string
  idempotencyKey: string
}

const idempotencyRecordSelect = {
  id: true,
  requestHash: true,
  state: true,
  lockedUntil: true,
  responseBody: true
} as const

function uniqueWhere(scope: IdempotencyScope) {
  return {
    scraperId_endpointKey_idempotencyKey: {
      scraperId: scope.scraperId,
      endpointKey: scope.endpointKey,
      idempotencyKey: scope.idempotencyKey
    }
  }
}

export async function findIdempotencyRecord(
  db: DbClient,
  scope: IdempotencyScope
) {
  return db.idempotencyRecord.findUnique({
    where: uniqueWhere(scope),
    select: idempotencyRecordSelect
  })
}

export async function findIdempotencyRecordOrThrow(
  db: DbClient,
  scope: IdempotencyScope
) {
  return db.idempotencyRecord.findUniqueOrThrow({
    where: uniqueWhere(scope),
    select: idempotencyRecordSelect
  })
}

export async function createCompletedIdempotency(
  db: DbClient,
  data: IdempotencyScope & {
    requestHash: string
    responseStatus: number
    responseBody: Prisma.InputJsonValue
    expiresAt: Date
  }
) {
  return db.idempotencyRecord.createMany({
    data: [
      {
        principalType: 'SCRAPER',
        scraperId: data.scraperId,
        endpointKey: data.endpointKey,
        idempotencyKey: data.idempotencyKey,
        requestHash: data.requestHash,
        state: 'COMPLETED',
        responseStatus: data.responseStatus,
        responseBody: data.responseBody,
        expiresAt: data.expiresAt
      }
    ],
    skipDuplicates: true
  })
}

export async function completeInProgressIdempotency(
  db: DbClient,
  input: IdempotencyScope & {
    requestHash: string
    responseStatus: number
    responseBody: Prisma.InputJsonValue
    expiresAt: Date
  }
) {
  return db.idempotencyRecord.updateMany({
    where: {
      scraperId: input.scraperId,
      endpointKey: input.endpointKey,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      state: 'IN_PROGRESS'
    },
    data: {
      state: 'COMPLETED',
      responseStatus: input.responseStatus,
      responseBody: input.responseBody,
      lockedUntil: null,
      expiresAt: input.expiresAt
    }
  })
}

export async function completeClaimedIdempotencyRecord(
  db: DbClient,
  input: {
    id: string
    requestHash: string
    responseStatus: number
    responseBody: Prisma.InputJsonValue
  }
) {
  return db.idempotencyRecord.updateMany({
    where: {
      id: input.id,
      requestHash: input.requestHash,
      state: 'IN_PROGRESS'
    },
    data: {
      state: 'COMPLETED',
      responseStatus: input.responseStatus,
      responseBody: input.responseBody,
      lockedUntil: null
    }
  })
}

export async function createInProgressIdempotency(
  db: DbClient,
  data: IdempotencyScope & {
    requestHash: string
    lockedUntil: Date
    expiresAt: Date
  }
) {
  return db.idempotencyRecord.createMany({
    data: [
      {
        principalType: 'SCRAPER',
        scraperId: data.scraperId,
        endpointKey: data.endpointKey,
        idempotencyKey: data.idempotencyKey,
        requestHash: data.requestHash,
        state: 'IN_PROGRESS',
        lockedUntil: data.lockedUntil,
        expiresAt: data.expiresAt
      }
    ],
    skipDuplicates: true
  })
}

export async function takeoverExpiredIdempotencyLock(
  db: DbClient,
  input: IdempotencyScope & {
    requestHash: string
    lockedUntil: Date
    expiresAt: Date
    previousLockedUntil: Date
  }
) {
  return db.idempotencyRecord.updateMany({
    where: {
      scraperId: input.scraperId,
      endpointKey: input.endpointKey,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      state: 'IN_PROGRESS',
      lockedUntil: input.previousLockedUntil
    },
    data: {
      lockedUntil: input.lockedUntil,
      expiresAt: input.expiresAt
    }
  })
}
