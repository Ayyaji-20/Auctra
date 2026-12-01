import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { registerScraper } from '../helpers/scraperAuth'
import {
  beginInProgressIdempotency,
  waitForConcurrentRequest
} from '../../src/modules/ingestion/idempotencyRecord.service'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'

function idempotencyWhere(
  scraperId: string,
  endpointKey: string,
  idempotencyKey: string
) {
  return {
    scraperId_endpointKey_idempotencyKey: {
      scraperId,
      endpointKey,
      idempotencyKey
    }
  }
}

describe('idempotency ownership atomicity', () => {
  let app!: TestApp
  let scraperId!: string

  beforeAll(async () => {
    app = await buildTestApp()
    scraperId = (
      await registerScraper(app, await getBaanknetSourceId(app.prisma))
    ).id
  })

  afterAll(async () => {
    await app.close()
  })

  it('does not let a second claimant acquire an active lock', async () => {
    const endpointKey = `test:active-lock:${randomUUID()}`
    const idempotencyKey = randomUUID()
    const requestHash = 'a'.repeat(64)

    const first = await app.prisma.$transaction((tx) =>
      beginInProgressIdempotency(tx, {
        scraperId,
        endpointKey,
        idempotencyKey,
        requestHash
      })
    )

    const second = app.prisma.$transaction((tx) =>
      beginInProgressIdempotency(tx, {
        scraperId,
        endpointKey,
        idempotencyKey,
        requestHash
      })
    )

    await expect(second).rejects.toMatchObject({
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      retryable: true
    })

    const stored = await app.prisma.idempotencyRecord.findUniqueOrThrow({
      where: idempotencyWhere(scraperId, endpointKey, idempotencyKey)
    })
    expect(stored.lockedUntil).toEqual(first.lockedUntil)
  })

  it('does not let a competing request overwrite an active lock hash', async () => {
    const endpointKey = `test:foreign-lock:${randomUUID()}`
    const idempotencyKey = randomUUID()
    const originalHash = 'b'.repeat(64)

    await app.prisma.$transaction((tx) =>
      beginInProgressIdempotency(tx, {
        scraperId,
        endpointKey,
        idempotencyKey,
        requestHash: originalHash
      })
    )

    await expect(
      app.prisma.$transaction((tx) =>
        beginInProgressIdempotency(tx, {
          scraperId,
          endpointKey,
          idempotencyKey,
          requestHash: 'c'.repeat(64)
        })
      )
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
      retryable: false
    })

    const stored = await app.prisma.idempotencyRecord.findUniqueOrThrow({
      where: idempotencyWhere(scraperId, endpointKey, idempotencyKey)
    })
    expect(stored.requestHash).toBe(originalHash)
    expect(stored.state).toBe('IN_PROGRESS')
  })

  it('allows one same-hash claimant to take over an expired lock', async () => {
    const endpointKey = `test:expired-lock:${randomUUID()}`
    const idempotencyKey = randomUUID()
    const requestHash = 'e'.repeat(64)

    await app.prisma.idempotencyRecord.create({
      data: {
        principalType: 'SCRAPER',
        scraperId,
        endpointKey,
        idempotencyKey,
        requestHash,
        state: 'IN_PROGRESS',
        lockedUntil: new Date(Date.now() - 1_000),
        expiresAt: new Date(Date.now() + 60_000)
      }
    })

    const claimed = await app.prisma.$transaction((tx) =>
      beginInProgressIdempotency(tx, {
        scraperId,
        endpointKey,
        idempotencyKey,
        requestHash
      })
    )

    expect(claimed.requestHash).toBe(requestHash)
    expect(claimed.lockedUntil!.getTime()).toBeGreaterThan(Date.now())
  })

  it('never downgrades a completed record while acquiring ownership', async () => {
    const endpointKey = `test:completed-lock:${randomUUID()}`
    const idempotencyKey = randomUUID()
    const requestHash = 'd'.repeat(64)
    const responseBody = { immutable: true }

    await app.prisma.idempotencyRecord.create({
      data: {
        principalType: 'SCRAPER',
        scraperId,
        endpointKey,
        idempotencyKey,
        requestHash,
        state: 'COMPLETED',
        responseStatus: 201,
        responseBody,
        expiresAt: new Date(Date.now() + 60_000)
      }
    })

    await expect(
      app.prisma.$transaction((tx) =>
        beginInProgressIdempotency(tx, {
          scraperId,
          endpointKey,
          idempotencyKey,
          requestHash
        })
      )
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_ALREADY_COMPLETED',
      retryable: true
    })

    const stored = await app.prisma.idempotencyRecord.findUniqueOrThrow({
      where: idempotencyWhere(scraperId, endpointKey, idempotencyKey)
    })
    expect(stored).toMatchObject({
      state: 'COMPLETED',
      responseStatus: 201,
      responseBody
    })
  })

  it('reports a still-running identical request as retryable', async () => {
    await expect(
      waitForConcurrentRequest(async () => null)
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      retryable: true
    })
  })
})
