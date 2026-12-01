import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  deleteTestUser,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import { testEmail } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'
import { lastPasswordResetEmail, sentEmails } from '../helpers/sentEmails'

function extractResetToken(resetUrl: string): string {
  const url = new URL(resetUrl)
  const token = url.searchParams.get('token')
  if (!token) {
    throw new Error('Reset URL missing token query parameter')
  }
  return token
}

describe('password reset flow', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
    await resetAuthRateLimits(app.prisma)
  })

  afterEach(async () => {
    sentEmails(app).clear()
    await resetAuthRateLimits(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('sends reset email and resets password', async () => {
    const email = testEmail('reset-flow')
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Reset User'
    })
    const newPassword = 'NewResetPass123!'

    try {
      const forgot = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/forgot-password',
        headers: { 'content-type': 'application/json' },
        payload: { email }
      })
      const forgotBody = expectSuccessEnvelope(forgot, 200)
      expect(forgotBody.data).toMatchObject({
        message: 'Password reset link has been sent to your email.'
      })

      const emailPayload = lastPasswordResetEmail(app)
      expect(emailPayload?.to).toBe(email)
      const token = extractResetToken(emailPayload!.resetUrl)

      const validate = await app.inject({
        method: 'GET',
        url: `/api/v1/auth/reset-password/validate?token=${encodeURIComponent(token)}`
      })
      expectSuccessEnvelope(validate, 200)
      expect((validate.json() as { data: { valid: boolean } }).data.valid).toBe(
        true
      )

      const reset = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/reset-password',
        headers: { 'content-type': 'application/json' },
        payload: {
          token,
          password: newPassword,
          confirmPassword: newPassword
        }
      })
      expectSuccessEnvelope(reset, 200)

      const oldLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: { email, password: TEST_ADMIN_PASSWORD }
      })
      expectErrorEnvelope(oldLogin, 401, 'AUTHENTICATION_REQUIRED')

      const newLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: { email, password: newPassword }
      })
      expectSuccessEnvelope(newLogin, 200)
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('returns generic success for unknown email to prevent enumeration', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/forgot-password',
      headers: { 'content-type': 'application/json' },
      payload: { email: testEmail('unknown-reset') }
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.data).toMatchObject({
      message: 'Password reset link has been sent to your email.'
    })
    expect(lastPasswordResetEmail(app)).toBeNull()
  })

  it('invalidates previous reset token when a new one is requested', async () => {
    const email = testEmail('invalidation-flow')
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Invalidation User'
    })

    try {
      // First forgot-password request
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/forgot-password',
        headers: { 'content-type': 'application/json' },
        payload: { email }
      })
      const firstToken = extractResetToken(
        lastPasswordResetEmail(app)!.resetUrl
      )

      // Second forgot-password request
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/forgot-password',
        headers: { 'content-type': 'application/json' },
        payload: { email }
      })
      const secondToken = extractResetToken(
        lastPasswordResetEmail(app)!.resetUrl
      )

      expect(firstToken).not.toBe(secondToken)

      // First token should now be invalid/used
      const validateFirst = await app.inject({
        method: 'GET',
        url: `/api/v1/auth/reset-password/validate?token=${firstToken}`
      })
      const firstBody = expectSuccessEnvelope(validateFirst, 200)
      expect(firstBody.data).toMatchObject({ valid: false })

      // Second token should be valid
      const validateSecond = await app.inject({
        method: 'GET',
        url: `/api/v1/auth/reset-password/validate?token=${secondToken}`
      })
      const secondBody = expectSuccessEnvelope(validateSecond, 200)
      expect(secondBody.data).toMatchObject({ valid: true })
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('revokes active sessions after password reset', async () => {
    const email = testEmail('reset-sessions')
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Session Reset User'
    })
    const newPassword = 'SessionResetPass123!'

    try {
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json' },
        payload: { email, password: TEST_ADMIN_PASSWORD }
      })

      const sessionBefore = await app.prisma.humanSession.count({
        where: { userId: user.id, status: 'ACTIVE' }
      })
      expect(sessionBefore).toBeGreaterThan(0)

      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/forgot-password',
        headers: { 'content-type': 'application/json' },
        payload: { email }
      })
      const token = extractResetToken(lastPasswordResetEmail(app)!.resetUrl)

      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/reset-password',
        headers: { 'content-type': 'application/json' },
        payload: {
          token,
          password: newPassword,
          confirmPassword: newPassword
        }
      })

      const activeSessions = await app.prisma.humanSession.count({
        where: { userId: user.id, status: 'ACTIVE' }
      })
      expect(activeSessions).toBe(0)
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('rejects mismatched confirm password', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      headers: { 'content-type': 'application/json' },
      payload: {
        token: 'prt_invalid',
        password: TEST_ADMIN_PASSWORD,
        confirmPassword: 'DifferentPass123!'
      }
    })
    const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'confirmPassword',
          message: 'Passwords do not match'
        })
      ])
    )
  })

  it('rejects invalid reset token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/reset-password',
      headers: { 'content-type': 'application/json' },
      payload: {
        token: 'prt_invalidtokenvalue',
        password: TEST_ADMIN_PASSWORD,
        confirmPassword: TEST_ADMIN_PASSWORD
      }
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })
})
