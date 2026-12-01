import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { loginHeaders, TEST_ADMIN_PASSWORD } from '../helpers/authSession'
import {
  cleanupTestUsersByEmailSuffix,
  testEmail
} from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'

describe('POST /api/v1/auth/register', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
    await resetAuthRateLimits(app.prisma)
  })

  afterEach(async () => {
    await cleanupTestUsersByEmailSuffix(app.prisma)
    await resetAuthRateLimits(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('registers a user without group memberships', async () => {
    const email = testEmail('register')
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'content-type': 'application/json' },
      payload: {
        email,
        displayName: 'Registered User',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const body = expectSuccessEnvelope(response, 201)
    expect(body.data).toMatchObject({
      email,
      displayName: 'Registered User'
    })

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email, password: TEST_ADMIN_PASSWORD }
    })
    expectSuccessEnvelope(login, 200)

    const headers = await loginHeaders(app, email, TEST_ADMIN_PASSWORD)
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers
    })
    expectErrorEnvelope(denied, 403, 'FORBIDDEN')
  })

  it('rejects duplicate email', async () => {
    const email = testEmail('register-dup')
    const payload = {
      email,
      displayName: 'First User',
      password: TEST_ADMIN_PASSWORD
    }
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'content-type': 'application/json' },
      payload
    })
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'content-type': 'application/json' },
      payload: { ...payload, displayName: 'Second User' }
    })
    expectErrorEnvelope(response, 409, 'EMAIL_EXISTS')
  })

  it('rejects short password', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'content-type': 'application/json' },
      payload: {
        email: testEmail('register-short'),
        displayName: 'Short Password',
        password: '1'
      }
    })
    const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'password',
          message: 'Use a password with at least 8 characters'
        })
      ])
    )
  })
})
