import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Prisma } from '@prisma/client'
import { buildTestApp } from '../helpers/buildTestApp'

describe('Reliability schema persistence', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('defines the shared auth rate-limit bucket model', () => {
    const modelNames = Prisma.dmmf.datamodel.models.map((model) => model.name)
    expect(modelNames).toContain('AuthRateLimitBucket')
    expect(modelNames).not.toContain('OutboxEvent')
  })

  it('uses the rate-limit key as the atomic bucket identity', async () => {
    const key = `auth:login:${randomUUID()}`
    const windowStartedAt = new Date('2026-09-06T06:00:00.000Z')
    const windowEndsAt = new Date('2026-09-06T06:01:00.000Z')
    const expiresAt = new Date('2026-09-06T06:02:00.000Z')

    await app.prisma.authRateLimitBucket.create({
      data: { key, windowStartedAt, windowEndsAt, expiresAt }
    })

    const incremented = await app.prisma.authRateLimitBucket.update({
      where: { key },
      data: { count: { increment: 1 } }
    })
    expect(incremented.count).toBe(1)

    await expect(
      app.prisma.authRateLimitBucket.create({
        data: { key, windowStartedAt, windowEndsAt, expiresAt }
      })
    ).rejects.toMatchObject({ code: 'P2002' })
  })
})
