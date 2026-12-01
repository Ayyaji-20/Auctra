import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp } from '../helpers/buildTestApp'
import { createCapturingLogger } from '../helpers/captureLogger'
import {
  accessAuthHeader,
  createUserWithPassword,
  deleteTestUser,
  loginAsAdmin,
  SUPER_ADMIN_PASSWORD,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import { ADMIN_EMAIL, testEmail } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'
import { hashRefreshToken } from '../../src/modules/auth/session.service'

describe('human login and session lifecycle', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>
  let logLines!: string[]

  beforeAll(async () => {
    const captured = createCapturingLogger()
    logLines = captured.lines
    app = await buildTestApp({ logger: captured.logger })
    await resetAuthRateLimits(app.prisma)
  })

  afterAll(async () => {
    await resetAuthRateLimits(app.prisma)
    await app.close()
  })

  it('logs in an active operator and returns tokens', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email: ADMIN_EMAIL, password: SUPER_ADMIN_PASSWORD }
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as {
      accessToken: string
      refreshToken: string
    }
    expect(data).not.toHaveProperty('expiresIn')
    expect(data).not.toHaveProperty('sessionId')
    expect(data).not.toHaveProperty('tokenType')
    expect(typeof data.accessToken).toBe('string')
    expect(data.accessToken.startsWith('at_')).toBe(true)
    expect(typeof data.refreshToken).toBe('string')
    expect(data.refreshToken.startsWith('rt_')).toBe(true)
  })

  it('rejects wrong password with 401 and a safe login message', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email: ADMIN_EMAIL, password: 'wrong-password' }
    })
    const body = expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
    expect(body.error.message).toBe('Invalid email or password')
  })

  it('rejects invalid login body with field-level details', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: { email: 'not-an-email' }
    })
    const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
    expect(body.error.message).toBe('Validation failed')
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        { path: 'email', message: 'Enter a valid email address' },
        { path: 'password', message: 'Password is required' }
      ])
    )
  })

  it('rejects disabled user with a generic 401', async () => {
    const user = await createUserWithPassword(app.prisma, {
      email: testEmail('disabled-login'),
      displayName: 'Disabled Login'
    })
    const disabled = await app.prisma.user.update({
      where: { id: user.id },
      data: { status: 'DISABLED' }
    })

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: { email: disabled.email, password: TEST_ADMIN_PASSWORD }
      })
      const body = expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
      expect(body.error.message).toBe('Invalid email or password')
    } finally {
      await deleteTestUser(app.prisma, disabled.id)
    }
  })

  it('allows access token on protected routes', async () => {
    const tokens = await loginAsAdmin(app)
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: accessAuthHeader(tokens.accessToken)
    })
    expectSuccessEnvelope(response, 200)
  })

  it('rotates refresh token and rejects replay of the old refresh token', async () => {
    const first = await loginAsAdmin(app)

    const refreshResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: { refreshToken: first.refreshToken }
    })
    const refreshed = expectSuccessEnvelope(refreshResponse, 200)
    const refreshedData = refreshed.data as {
      accessToken: string
      refreshToken: string
    }
    expect(refreshedData.refreshToken).not.toBe(first.refreshToken)
    expect(refreshedData.accessToken).not.toBe(first.accessToken)
    expect(refreshedData).not.toHaveProperty('sessionId')

    const replayResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: { refreshToken: first.refreshToken }
    })
    expectErrorEnvelope(replayResponse, 401, 'AUTHENTICATION_REQUIRED')

    const staleAccess = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: accessAuthHeader(first.accessToken)
    })
    expectErrorEnvelope(staleAccess, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('revokes refresh token on logout', async () => {
    const tokens = await loginAsAdmin(app)

    const logoutResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { 'content-type': 'application/json' },
      payload: { refreshToken: tokens.refreshToken }
    })
    expectSuccessEnvelope(logoutResponse, 200)

    const refreshResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: { refreshToken: tokens.refreshToken }
    })
    expectErrorEnvelope(refreshResponse, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('does not log plaintext passwords or refresh tokens', async () => {
    const tokens = await loginAsAdmin(app)
    const combined = logLines.join('\n')
    expect(combined).not.toContain(TEST_ADMIN_PASSWORD)
    expect(combined).not.toContain(tokens.refreshToken)
    expect(combined).not.toContain(tokens.accessToken)
  })

  it('rejects unknown refresh token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: { refreshToken: `rt_${randomUUID().replace(/-/g, '')}` }
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('rejects expired refresh token and marks the session EXPIRED', async () => {
    const tokens = await loginAsAdmin(app)
    const refreshTokenHash = hashRefreshToken(tokens.refreshToken)

    await app.prisma.humanSession.update({
      where: { refreshTokenHash },
      data: { expiresAt: new Date(Date.now() - 60_000) }
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: { refreshToken: tokens.refreshToken }
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')

    const session = await app.prisma.humanSession.findUnique({
      where: { refreshTokenHash }
    })
    expect(session?.status).toBe('EXPIRED')
  })
})
