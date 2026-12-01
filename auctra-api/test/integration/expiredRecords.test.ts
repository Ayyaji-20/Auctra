import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { createUserWithPassword } from '../helpers/authSession'
import {
  cleanupTestUsersByEmailSuffix,
  testEmail
} from '../helpers/testDatabase'
import { deleteExpiredRecords } from '../../src/modules/maintenance/expiredRecords.service'

const DAY_MS = 24 * 60 * 60 * 1000

describe('deleteExpiredRecords', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await cleanupTestUsersByEmailSuffix(app.prisma)
    await app.close()
  })

  it('deletes rows past their retention and keeps the rest', async () => {
    const now = new Date()
    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS)
    const user = await createUserWithPassword(app.prisma, {
      email: testEmail('sweep'),
      displayName: 'Sweep User'
    })
    const session = (suffix: string, expiresAt: Date) =>
      app.prisma.humanSession.create({
        data: {
          userId: user.id,
          refreshTokenHash: `sweep-${suffix}-${user.id}`,
          expiresAt
        }
      })
    const [oldSession, recentSession] = await Promise.all([
      session('old', ago(31)),
      session('recent', ago(5))
    ])
    const token = (suffix: string, expiresAt: Date) =>
      app.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: `sweep-${suffix}-${user.id}`,
          expiresAt
        }
      })
    const [oldToken, freshToken] = await Promise.all([
      token('old', ago(2)),
      token('fresh', new Date(now.getTime() + DAY_MS))
    ])
    const bucket = (key: string, expiresAt: Date) =>
      app.prisma.authRateLimitBucket.create({
        data: {
          key,
          count: 1,
          windowStartedAt: ago(1),
          windowEndsAt: expiresAt,
          expiresAt
        }
      })
    await Promise.all([
      bucket(`sweep-old-${user.id}`, ago(0.01)),
      bucket(`sweep-live-${user.id}`, new Date(now.getTime() + DAY_MS))
    ])

    const deleted = await deleteExpiredRecords(app.prisma, now)

    expect(deleted.human_sessions).toBeGreaterThanOrEqual(1)
    const remainingSessions = await app.prisma.humanSession.findMany({
      where: { id: { in: [oldSession.id, recentSession.id] } },
      select: { id: true }
    })
    expect(remainingSessions).toEqual([{ id: recentSession.id }])
    const remainingTokens = await app.prisma.passwordResetToken.findMany({
      where: { id: { in: [oldToken.id, freshToken.id] } },
      select: { id: true }
    })
    expect(remainingTokens).toEqual([{ id: freshToken.id }])
    const buckets = await app.prisma.authRateLimitBucket.findMany({
      where: { key: { startsWith: 'sweep-' } },
      select: { key: true }
    })
    expect(buckets).toEqual([{ key: `sweep-live-${user.id}` }])
  })
})
