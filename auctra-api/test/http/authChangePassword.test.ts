import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  createUserWithPassword,
  deleteTestUser,
  loginAsAdmin,
  loginUser,
  TEST_ADMIN_PASSWORD
} from '../helpers/authSession'
import { testEmail } from '../helpers/testDatabase'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'

describe('change password', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterEach(async () => {
    // per-test cleanup in try/finally blocks
  })

  afterAll(async () => {
    await app.close()
  })

  it('changes password when current password is correct', async () => {
    const email = testEmail('change-pass')
    const newPassword = 'ChangedPass123!'
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Change Pass User'
    })

    try {
      const tokens = await loginUser(app, email, TEST_ADMIN_PASSWORD)
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokens.accessToken}`
        },
        payload: {
          currentPassword: TEST_ADMIN_PASSWORD,
          newPassword,
          confirmPassword: newPassword
        }
      })
      const body = expectSuccessEnvelope(response, 200)
      expect(body.data).toMatchObject({
        message: 'Your password has been changed successfully.'
      })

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

  it('revokes active sessions after password change', async () => {
    const email = testEmail('change-pass-sessions')
    const newPassword = 'ChangedSessionPass123!'
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Change Pass Sessions User'
    })

    try {
      const tokens = await loginUser(app, email, TEST_ADMIN_PASSWORD)
      const sessionBefore = await app.prisma.humanSession.count({
        where: { userId: user.id, status: 'ACTIVE' }
      })
      expect(sessionBefore).toBeGreaterThan(0)

      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokens.accessToken}`
        },
        payload: {
          currentPassword: TEST_ADMIN_PASSWORD,
          newPassword,
          confirmPassword: newPassword
        }
      })
      expectSuccessEnvelope(response, 200)

      const activeSessions = await app.prisma.humanSession.count({
        where: { userId: user.id, status: 'ACTIVE' }
      })
      expect(activeSessions).toBe(0)

      const me = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${tokens.accessToken}` }
      })
      expectErrorEnvelope(me, 401, 'AUTHENTICATION_REQUIRED')

      const refresh = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { 'content-type': 'application/json' },
        payload: { refreshToken: tokens.refreshToken }
      })
      expectErrorEnvelope(refresh, 401, 'AUTHENTICATION_REQUIRED')
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('rejects incorrect current password', async () => {
    const email = testEmail('change-pass-bad')
    const user = await createUserWithPassword(app.prisma, {
      email,
      displayName: 'Bad Change User'
    })

    try {
      const tokens = await loginUser(app, email, TEST_ADMIN_PASSWORD)
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokens.accessToken}`
        },
        payload: {
          currentPassword: 'WrongPass123!',
          newPassword: 'NewPass12345!',
          confirmPassword: 'NewPass12345!'
        }
      })
      const body = expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
      expect(body.error.message).toBe('Current password is incorrect.')
    } finally {
      await deleteTestUser(app.prisma, user.id)
    }
  })

  it('requires authentication', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { 'content-type': 'application/json' },
      payload: {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: 'NewPass12345!',
        confirmPassword: 'NewPass12345!'
      }
    })
    expectErrorEnvelope(response, 401, 'AUTHENTICATION_REQUIRED')
  })

  it('rejects mismatched confirm password', async () => {
    const tokens = await loginAsAdmin(app)
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens.accessToken}`
      },
      payload: {
        currentPassword: TEST_ADMIN_PASSWORD,
        newPassword: 'NewPass12345!',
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
})
