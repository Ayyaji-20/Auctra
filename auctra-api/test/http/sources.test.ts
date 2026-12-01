import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  deleteTestUser,
  loginAsAdminHeader,
  loginHeaders
} from '../helpers/authSession'
import { testEmail } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'

function uniqueSourceName(): string {
  return `Test Source ${randomUUID().slice(0, 8)}`
}

describe('admin source registration', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  it('denies unauthorized callers', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/v1/sources' })
    expectErrorEnvelope(missing, 401, 'AUTHENTICATION_REQUIRED')

    const user = await createUserWithPassword(app.prisma, {
      email: testEmail('src-denied'),
      displayName: 'No Source Perm'
    })
    try {
      const userAuth = await loginHeaders(app, user.email!)
      const denied = await app.inject({
        method: 'POST',
        url: '/api/v1/sources',
        headers: { 'content-type': 'application/json', ...userAuth },
        payload: {
          name: uniqueSourceName(),
          baseUrl: 'https://example.invalid'
        }
      })
      expectErrorEnvelope(denied, 403, 'FORBIDDEN')
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('creates a source and returns it on list and get', async () => {
    const name = uniqueSourceName()
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/sources',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        name,
        baseUrl: 'https://example.invalid/portal',
        description: 'Issue 10 source'
      }
    })
    const body = expectSuccessEnvelope(created, 201)
    const source = body.data as {
      id: string
      code: string
      status: string
      version: number
      baseUrl: string
    }
    expect(source).toMatchObject({
      name,
      status: 'ACTIVE',
      version: 1
    })
    expect(source.code).toMatch(/^TEST_SOURCE_/)
    expect(source.baseUrl.startsWith('https://')).toBe(true)

    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/sources',
      headers: adminAuth
    })
    const listBody = expectSuccessEnvelope(listed, 200)
    const items = (listBody.data as { items: { name: string }[] }).items
    expect(items.some((item) => item.name === name)).toBe(true)

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/sources/${source.id}`,
      headers: adminAuth
    })
    expectSuccessEnvelope(detail, 200)
  })

  it('rejects duplicate source codes with a deterministic conflict', async () => {
    const payload = {
      name: uniqueSourceName(),
      baseUrl: 'https://www.baanknet.com'
    }
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/sources',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload
    })
    expectSuccessEnvelope(first, 201)
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/sources',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload
    })
    expectErrorEnvelope(response, 409, 'SOURCE_CODE_EXISTS')
  })

  it('derives a source code from the name', async () => {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()
    const name = `Baank Portal ${suffix}`
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/sources',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        name,
        baseUrl: 'https://example.invalid/lower'
      }
    })
    const source = expectSuccessEnvelope(created, 201).data as { code: string }
    expect(source.code).toBe(`BAANK_PORTAL_${suffix}`)
  })

  it('persists disable and enable', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/sources',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        name: uniqueSourceName(),
        baseUrl: 'https://toggle.example.invalid'
      }
    })
    const source = expectSuccessEnvelope(created, 201).data as {
      id: string
      version: number
      status: string
    }

    const disabled = await app.inject({
      method: 'POST',
      url: `/api/v1/sources/${source.id}/disable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: source.version }
    })
    const disabledBody = expectSuccessEnvelope(disabled, 200).data as {
      status: string
      version: number
    }
    expect(disabledBody.status).toBe('DISABLED')

    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/sources/${source.id}`,
      headers: adminAuth
    })
    expect(
      (expectSuccessEnvelope(fetched, 200).data as { status: string }).status
    ).toBe('DISABLED')

    const enabled = await app.inject({
      method: 'POST',
      url: `/api/v1/sources/${source.id}/enable`,
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { version: disabledBody.version }
    })
    expect(
      (expectSuccessEnvelope(enabled, 200).data as { status: string }).status
    ).toBe('ACTIVE')
  })
})
