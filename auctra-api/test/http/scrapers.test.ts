import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { createCapturingLogger } from '../helpers/captureLogger'
import {
  createUserWithPassword,
  deleteTestUser,
  loginAsAdminHeader,
  loginHeaders
} from '../helpers/authSession'
import { testEmail } from '../helpers/testDatabase'
import { getAdminUserId } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'

function uniqueScraperName(): string {
  return `Test scraper ${randomUUID().slice(0, 8)}`
}

type RegisterResponse = {
  id: string
  sourceId: string
  name: string
  code: string
  status: string
  version: number
  nextRunAt: string | null
  scheduleIntervalSeconds: number
  credentials: { keyId: string; secret?: string }[]
  credential: {
    keyId: string
    secret: string
    status: string
  }
}

describe('admin scraper registration', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminId!: string
  let adminAuth!: Record<string, string>
  let baanknetId!: string
  let logLines!: string[]

  beforeAll(async () => {
    const captured = createCapturingLogger()
    logLines = captured.lines
    app = await buildTestApp({ logger: captured.logger })
    adminId = await getAdminUserId(app.prisma)
    adminAuth = await loginAsAdminHeader(app)
    baanknetId = await getBaanknetSourceId(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('denies unauthorized callers', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/v1/scrapers' })
    expectErrorEnvelope(missing, 401, 'AUTHENTICATION_REQUIRED')

    const user = await createUserWithPassword(app.prisma, {
      email: testEmail('scr-denied'),
      displayName: 'No Scraper Perm'
    })
    try {
      const userAuth = await loginHeaders(app, user.email!)
      const denied = await app.inject({
        method: 'POST',
        url: '/api/v1/scrapers',
        headers: { 'content-type': 'application/json', ...userAuth },
        payload: {
          sourceId: baanknetId,
          name: uniqueScraperName()
        }
      })
      expectErrorEnvelope(denied, 403, 'FORBIDDEN')
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('registers a scraper and returns the secret only once', async () => {
    const name = uniqueScraperName()
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        sourceId: baanknetId,
        name
      }
    })
    const body = expectSuccessEnvelope(created, 201)
    const scraper = body.data as RegisterResponse

    expect(scraper.name).toBe(name)
    expect(scraper.sourceId).toBe(baanknetId)
    expect(scraper.status).toBe('ACTIVE')
    expect(scraper.scheduleIntervalSeconds).toBe(86400)
    expect(scraper.nextRunAt).toBeNull()
    expect(scraper.credential.keyId).toMatch(/^ak_/)
    expect(scraper.credential.secret.length).toBeGreaterThanOrEqual(32)
    expect(JSON.stringify(scraper.credentials[0])).not.toContain(
      scraper.credential.secret
    )

    const stored = await app.prisma.scraperCredential.findUniqueOrThrow({
      where: { keyId: scraper.credential.keyId }
    })
    expect(stored.secretHash).not.toBe(scraper.credential.secret)
    expect(stored.secretHash.startsWith('scrypt:')).toBe(true)

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/scrapers/${scraper.id}`,
      headers: adminAuth
    })
    const detailBody = expectSuccessEnvelope(detail, 200)
    const json = JSON.stringify(detailBody)
    expect(json).not.toContain(scraper.credential.secret)
    expect(json).not.toContain('secretHash')
    expect(json).not.toMatch(/"secret"\s*:/)

    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/scrapers',
      headers: adminAuth
    })
    const listJson = JSON.stringify(expectSuccessEnvelope(listed, 200))
    expect(listJson).not.toContain(scraper.credential.secret)

    const logBlob = logLines.join('\n')
    expect(logBlob).not.toContain(scraper.credential.secret)
  })

  it('derives a scraper code from the name', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()
    const name = `Primary crawler ${suffix}`
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        sourceId: baanknetId,
        name
      }
    })
    const scraper = expectSuccessEnvelope(created, 201).data as {
      code: string
    }
    expect(scraper.code).toBe(`PRIMARY_CRAWLER_${suffix}`)
  })

  it('rejects duplicate scraper identity with a deterministic conflict', async () => {
    const payload = {
      sourceId: baanknetId,
      name: uniqueScraperName()
    }
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload
    })
    expectSuccessEnvelope(first, 201)

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload
    })
    expectErrorEnvelope(second, 409, 'SCRAPER_CODE_EXISTS')
    expect(JSON.stringify(second.json())).not.toMatch(/"secret"\s*:/)
  })

  it('returns 404 when the source is missing', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        sourceId: randomUUID(),
        name: uniqueScraperName()
      }
    })
    expectErrorEnvelope(response, 404, 'SOURCE_NOT_FOUND')
  })

  it('rejects registration against a disabled source', async () => {
    const source = await app.prisma.source.create({
      data: {
        code: `T${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`,
        name: 'Disabled source',
        baseUrl: 'https://disabled.example.invalid',
        status: 'DISABLED',
        createdById: adminId,
        updatedById: adminId
      }
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        sourceId: source.id,
        name: uniqueScraperName()
      }
    })
    expectErrorEnvelope(response, 400, 'SOURCE_DISABLED')
  })

  it('persists scraper disablement', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        sourceId: baanknetId,
        name: uniqueScraperName()
      }
    })
    const scraper = expectSuccessEnvelope(created, 201).data as RegisterResponse

    const disabled = await app.inject({
      method: 'POST',
      url: `/api/v1/scrapers/${scraper.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: scraper.version }
    })
    expect(
      (expectSuccessEnvelope(disabled, 200).data as { status: string }).status
    ).toBe('DISABLED')

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/scrapers/${scraper.id}`,
      headers: adminAuth
    })
    expect(
      (expectSuccessEnvelope(fetched, 200).data as { status: string }).status
    ).toBe('DISABLED')
  })

  it('updates scraper schedule fields with optimistic locking', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/scrapers',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        sourceId: baanknetId,
        name: uniqueScraperName()
      }
    })
    const scraper = expectSuccessEnvelope(created, 201).data as RegisterResponse

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/scrapers/${scraper.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        version: scraper.version,
        nextRunAt: '2026-09-10T12:00:00.000Z',
        scheduleIntervalSeconds: 7200
      }
    })
    const updated = expectSuccessEnvelope(patched, 200).data as RegisterResponse
    expect(updated.nextRunAt).toBe('2026-09-10T12:00:00.000Z')
    expect(updated.scheduleIntervalSeconds).toBe(7200)
    expect(updated.version).toBe(scraper.version + 1)

    const conflict = await app.inject({
      method: 'PATCH',
      url: `/api/v1/scrapers/${scraper.id}`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        version: scraper.version,
        nextRunAt: null
      }
    })
    expectErrorEnvelope(conflict, 409, 'VERSION_CONFLICT')
  })
})
