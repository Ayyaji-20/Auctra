import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure
} from '../../src/lib/rateLimit'

describe('PostgreSQL auth rate limiting', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('does not lose concurrent failure increments and supports cleanup', async () => {
    const key = `test:${randomUUID()}`

    await Promise.all(
      Array.from({ length: 25 }, () => recordAuthFailure(app.prisma, key))
    )

    const bucket = await app.prisma.authRateLimitBucket.findUniqueOrThrow({
      where: { key }
    })
    expect(bucket.count).toBe(25)
    expect(await isAuthRateLimited(app.prisma, key)).toBe(true)

    await clearAuthFailures(app.prisma, key)
    expect(
      await app.prisma.authRateLimitBucket.findUnique({ where: { key } })
    ).toBeNull()
  })

  it('resets the window when the previous window has expired', async () => {
    const key = `test:${randomUUID()}`
    const windowStartedAt = new Date(Date.now() - 120_000)
    const windowEndsAt = new Date(Date.now() - 60_000)
    await app.prisma.authRateLimitBucket.create({
      data: {
        key,
        count: 20,
        windowStartedAt,
        windowEndsAt,
        expiresAt: new Date(Date.now() + 60_000)
      }
    })

    await recordAuthFailure(app.prisma, key)

    const bucket = await app.prisma.authRateLimitBucket.findUniqueOrThrow({
      where: { key }
    })
    expect(bucket.count).toBe(1)
    expect(bucket.windowEndsAt.getTime()).toBeGreaterThan(Date.now() - 1_000)
  })
})
