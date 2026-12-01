import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { createCapturingLogger } from '../helpers/captureLogger'
import { loginAsAdminHeader } from '../helpers/authSession'
import { getAdminUserId } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'
import { env } from '../../src/config/env'
import { scraperBearerToken } from '../../src/lib/scraperCredential'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
import {
  bearerHeader,
  registerScraper,
  uniqueScraperCode,
  type RegisteredScraper
} from '../helpers/scraperAuth'

describe('scraper credential auth', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let adminAuth!: Record<string, string>
  let baanknetId!: string
  let scraper!: RegisteredScraper
  let logLines!: string[]

  beforeAll(async () => {
    const captured = createCapturingLogger()
    logLines = captured.lines
    app = await buildTestApp({ logger: captured.logger })
    await resetAuthRateLimits(app.prisma)
    adminId = await getAdminUserId(app.prisma)
    adminAuth = await loginAsAdminHeader(app)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    await resetAuthRateLimits(app.prisma)
    await app.close()
  })

  it('returns 401 when authorization header is missing', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me'
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 401 for malformed bearer token', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: { authorization: 'Bearer not-a-valid-token' }
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 401 for unknown key id', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(
        'ak_unknownkeyid123456',
        'wrongsecretwrongsecretwrongsecret'
      )
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 401 for wrong secret', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(
        scraper.credential.keyId,
        'wrongsecretwrongsecretwrongsecret'
      )
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns a SCRAPER principal for a valid BAANKNET credential', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({
      identityType: 'SCRAPER',
      identityId: scraper.id,
      scraperId: scraper.id,
      sourceId: baanknetId,
      status: 'ACTIVE',
      permissions: expect.arrayContaining([
        'ingestion:write',
        'ingestion:read'
      ]),
      nextRunAt: null,
      scheduleIntervalSeconds: 86400
    })
  })

  it('ignores payload source/scraper identity and uses the principal', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/me',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
      },
      payload: {
        sourceId: randomUUID(),
        scraperId: randomUUID()
      }
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({
      sourceId: baanknetId,
      scraperId: scraper.id,
      ignoredPayload: {
        sourceId: expect.any(String),
        scraperId: expect.any(String)
      }
    })
  })

  it('returns 401 for human access token on scraper-only routes', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: adminAuth
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns runtime config for a disabled scraper on GET /me', async () => {
    const local = await registerScraper(app, baanknetId)
    const disabled = await app.inject({
      method: 'POST',
      url: `/api/v1/scrapers/${local.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: local.version }
    })
    expectSuccessEnvelope(disabled, 200)

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(local.credential.keyId, local.credential.secret)
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({
      status: 'DISABLED',
      scraperId: local.id,
      nextRunAt: null,
      scheduleIntervalSeconds: 86400
    })
  })

  it('returns 403 SCRAPER_DISABLED on write routes after scraper disablement', async () => {
    const local = await registerScraper(app, baanknetId)
    const disabled = await app.inject({
      method: 'POST',
      url: `/api/v1/scrapers/${local.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: local.version }
    })
    expectSuccessEnvelope(disabled, 200)

    const mePost = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/me',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(local.credential.keyId, local.credential.secret)
      },
      payload: {}
    })
    expectErrorEnvelope(mePost, 403, 'SCRAPER_DISABLED')

    const runStart = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(local.credential.keyId, local.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        contractVersion: '1.0',
        clientRunId: randomUUID(),
        mode: 'TARGETED',
        scope: { city: 'Bengaluru', bank: 'Union Bank', pageLimit: 10 },
        startedAt: '2026-08-15T08:30:00Z',
        scraperVersion: 'test'
      }
    })
    expectErrorEnvelope(runStart, 403, 'SCRAPER_DISABLED')
  })

  it('returns 403 SOURCE_NOT_ALLOWED when source is disabled', async () => {
    const source = await app.prisma.source.create({
      data: {
        code: `T${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
        name: 'Disabled for auth',
        baseUrl: 'https://disabled-auth.example.invalid',
        status: 'DISABLED',
        createdById: adminId,
        updatedById: adminId
      }
    })
    const { hashSecret } = await import('../../src/lib/scraperCredential')
    const secret = 'testsecretforauthflowtestsecret12'
    const secretHash = await hashSecret(secret)
    const keyId = `ak_${randomUUID().replace(/-/g, '')}`
    await app.prisma.scraper.create({
      data: {
        sourceId: source.id,
        code: uniqueScraperCode(),
        name: 'Disabled source scraper',
        createdById: adminId,
        updatedById: adminId,
        credentials: {
          create: {
            keyId,
            secretHash,
            createdById: adminId
          }
        }
      }
    })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(keyId, secret)
    })
    expectErrorEnvelope(response, 403, 'SOURCE_NOT_ALLOWED')
  })

  it('returns 401 for revoked credential', async () => {
    const local = await registerScraper(app, baanknetId)
    await app.prisma.scraperCredential.update({
      where: { keyId: local.credential.keyId },
      data: { status: 'REVOKED', revokedAt: new Date() }
    })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(local.credential.keyId, local.credential.secret)
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('does not leak secrets or authorization headers in responses or logs', async () => {
    logLines.length = 0
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    })
    expectSuccessEnvelope(response, 200)
    const responseText = JSON.stringify(response.json())
    expect(responseText).not.toContain(scraper.credential.secret)
    expect(responseText).not.toMatch(/"authorization"\s*:/i)

    const failed = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(
        scraper.credential.keyId,
        'wrongsecretwrongsecretwrong'
      )
    })
    expectErrorEnvelope(failed, 401, 'AUTHENTICATION_REQUIRED')
    const errorText = JSON.stringify(failed.json())
    expect(errorText).not.toContain(scraper.credential.secret)
    expect(errorText).not.toMatch(/"authorization"\s*:/i)

    const logBlob = logLines.join('\n')
    expect(logBlob).not.toContain(scraper.credential.secret)
    expect(logBlob).not.toContain(
      scraperBearerToken(scraper.credential.keyId, scraper.credential.secret)
    )
  })
})

describe('scraper auth rate limiting', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let baanknetId!: string
  let scraper!: RegisteredScraper
  const previousMax = env.AUTH_FAILURE_MAX
  const previousWindow = env.AUTH_FAILURE_WINDOW_MS

  beforeAll(async () => {
    env.AUTH_FAILURE_MAX = 3
    env.AUTH_FAILURE_WINDOW_MS = 60_000
    app = await buildTestApp()
    await resetAuthRateLimits(app.prisma)
    adminId = await getAdminUserId(app.prisma)
    baanknetId = await getBaanknetSourceId(app.prisma)
    scraper = await registerScraper(app, baanknetId)
  })

  afterAll(async () => {
    env.AUTH_FAILURE_MAX = previousMax
    env.AUTH_FAILURE_WINDOW_MS = previousWindow
    await resetAuthRateLimits(app.prisma)
    await app.close()
  })

  it('returns 429 after repeated authentication failures', async () => {
    await resetAuthRateLimits(app.prisma)
    for (let i = 0; i < 3; i++) {
      const failed = await app.inject({
        method: 'GET',
        url: '/api/v1/ingestion/me',
        headers: bearerHeader(
          scraper.credential.keyId,
          'wrongsecretwrongsecretwrong'
        )
      })
      expectErrorEnvelope(failed, 401, 'AUTHENTICATION_REQUIRED')
    }

    const limited = await app.inject({
      method: 'GET',
      url: '/api/v1/ingestion/me',
      headers: bearerHeader(
        scraper.credential.keyId,
        'wrongsecretwrongsecretwrong'
      )
    })
    expectErrorEnvelope(limited, 429, 'RATE_LIMITED')
  })
})
