import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  deleteTestUser,
  loginAsAdminHeader,
  loginHeaders,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import { testEmail } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { humanBearerHeader } from '../../src/lib/accessToken'

describe('auth guard', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterAll(async () => {
    await app.close()
  })

  it('returns 401 when authorization header is missing', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users'
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 401 for a malformed bearer token', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: { authorization: 'Bearer not-a-valid-token' }
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('returns 403 for a user with no group membership', async () => {
    const noPermsUser = await createUserWithPassword(app.prisma, {
      email: testEmail('no-perms'),
      displayName: 'No Perms'
    })

    try {
      const headers = await loginHeaders(app, noPermsUser.email!)
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers
      })
      expectErrorEnvelope(response, 403, 'FORBIDDEN')
    } finally {
      await deleteTestUser(app.prisma, noPermsUser.id)
    }
  })

  it('returns 403 for a disabled user', async () => {
    const activeUser = await createUserWithPassword(app.prisma, {
      email: testEmail('disabled'),
      displayName: 'Disabled'
    })
    const headers = await loginHeaders(app, activeUser.email!)

    await app.prisma.user.update({
      where: { id: activeUser.id },
      data: { status: 'DISABLED' }
    })

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers
      })
      const body = expectErrorEnvelope(response, 403, 'ACCOUNT_DISABLED')
      expect(body.error.message).toBe('Account disabled')
    } finally {
      await deleteTestUser(app.prisma, activeUser.id)
    }
  })

  it('returns 200 for a valid admin user', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: adminAuth
    })
    expectSuccessEnvelope(response, 200)
  })

  it('allows admin to create a user', async () => {
    const email = testEmail('auth-create')
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Auth Test',
        password: TEST_ADMIN_PASSWORD
      }
    })
    expectSuccessEnvelope(response, 201)

    await app.prisma.user.delete({ where: { email } })
  })

  it('does not require auth for /healthz', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/healthz'
    })
    expect(response.statusCode).toBe(200)
  })

  it('rejects scraper bearer tokens on human-only routes', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: humanBearerHeader('at_invalid.token')
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })
})
