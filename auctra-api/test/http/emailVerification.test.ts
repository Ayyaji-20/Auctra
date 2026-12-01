import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { generateEmailVerificationToken } from '../../src/lib/opaqueTokens'
import { lastVerificationEmail, sentEmails } from '../helpers/sentEmails'

describe('public registration & email verification', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('registers a customer user with isEmailVerified = false and dispatches verification email', async () => {
    sentEmails(app).clear()
    const email = `customer-${Date.now()}@example.com`

    const registerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email,
        password: 'Password123!',
        displayName: 'Test Customer'
      }
    })

    expect(registerRes.statusCode).toBe(201)
    const body = (expectSuccessEnvelope(registerRes, 201) as any).data
    expect(body.email).toBe(email)
    expect(body.isEmailVerified).toBe(false)

    // Check DB record
    const userInDb = await app.prisma.user.findUniqueOrThrow({
      where: { email }
    })
    expect(userInDb.userType).toBe('CUSTOMER')
    expect(userInDb.isEmailVerified).toBe(false)

    // Check dispatched email
    const dispatchedEmail = lastVerificationEmail(app)
    expect(dispatchedEmail).not.toBeNull()
    expect(dispatchedEmail?.to).toBe(email)
    expect(dispatchedEmail?.verificationUrl).toContain(
      'http://localhost:3000/api/v1/auth/verify-email?token=evt_'
    )

    // Extract token from URL
    const token = dispatchedEmail!.verificationUrl.split('token=')[1]
    expect(token).toBeDefined()

    // Verify email using token
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token }
    })

    expect(verifyRes.statusCode).toBe(200)
    const verifyBody = (expectSuccessEnvelope(verifyRes, 200) as any).data
    expect(verifyBody.success).toBe(true)

    // Verify DB updated
    const updatedUser = await app.prisma.user.findUniqueOrThrow({
      where: { email }
    })
    expect(updatedUser.isEmailVerified).toBe(true)
    expect(updatedUser.emailVerifiedAt).not.toBeNull()
  })

  it('serves a verify page that confirms through the existing POST', async () => {
    sentEmails(app).clear()
    const email = `verify-page-${Date.now()}@example.com`

    const registerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email,
        password: 'Password123!',
        displayName: 'Verify Page'
      }
    })
    expect(registerRes.statusCode).toBe(201)

    const dispatchedEmail = await waitForVerificationEmail()
    expect(dispatchedEmail).not.toBeNull()
    const token = dispatchedEmail!.verificationUrl.split('token=')[1]
    const page = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/verify-email?token=${token}`
    })

    expect(page.statusCode).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.body).toContain('/api/v1/auth/verify-email')
    expect(page.body).toContain('Email verified successfully!')
    expect(page.body).toContain(JSON.stringify(token))

    const beforePost = await app.prisma.user.findUniqueOrThrow({
      where: { email }
    })
    expect(beforePost.isEmailVerified).toBe(false)

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token }
    })
    expect(verifyRes.statusCode).toBe(200)
    const verifyBody = (expectSuccessEnvelope(verifyRes, 200) as any).data
    expect(verifyBody.success).toBe(true)

    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token }
    })
    expect(again.statusCode).toBe(400)
    expectErrorEnvelope(again, 400, 'ALREADY_VERIFIED')
  })

  it('rejects an invalid verification token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: 'evt_invalidtoken12345' }
    })

    expect(res.statusCode).toBe(400)
    expectErrorEnvelope(res, 400, 'INVALID_TOKEN')
  })

  async function waitForVerificationEmail(timeoutMs = 1000) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      const email = lastVerificationEmail(app)
      if (email) return email
      await new Promise((r) => setTimeout(r, 20))
    }
    return lastVerificationEmail(app)
  }

  it('resends verification email for an unverified user, invalidating prior tokens', async () => {
    sentEmails(app).clear()
    const email = `unverified-${Date.now()}@example.com`

    // Register user
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        email,
        password: 'Password123!',
        displayName: 'Unverified Customer'
      }
    })

    const firstEmail = await waitForVerificationEmail()
    expect(firstEmail).not.toBeNull()
    const firstToken = firstEmail!.verificationUrl.split('token=')[1]

    sentEmails(app).clear()

    // Request resend
    const resendRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify/resend',
      payload: { email }
    })

    expect(resendRes.statusCode).toBe(200)
    const resendBody = (expectSuccessEnvelope(resendRes, 200) as any).data
    expect(resendBody.message).toContain('verification link has been sent')

    const secondEmail = await waitForVerificationEmail()
    expect(secondEmail).not.toBeNull()
    const secondToken = secondEmail!.verificationUrl.split('token=')[1]
    expect(secondToken).not.toBe(firstToken)

    // First token should now be invalidated
    const verifyOldRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: firstToken }
    })
    expect(verifyOldRes.statusCode).toBe(400)
    expectErrorEnvelope(verifyOldRes, 400, 'TOKEN_EXPIRED')

    // Second token should succeed
    const verifyNewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token: secondToken }
    })
    expect(verifyNewRes.statusCode).toBe(200)
    const verifyData = (expectSuccessEnvelope(verifyNewRes, 200) as any).data
    expect(verifyData.success).toBe(true)
  })

  it('returns generic success on resend for nonexistent or already-verified email without dispatching', async () => {
    sentEmails(app).clear()

    // Non-existent email
    const nonExistentRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify/resend',
      payload: { email: 'nonexistent@example.com' }
    })
    expect(nonExistentRes.statusCode).toBe(200)
    expect(lastVerificationEmail(app)).toBeNull()

    // Already-verified email
    const email = `verified-${Date.now()}@example.com`
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'Password123!', displayName: 'Verified' }
    })
    const registeredEmail = await waitForVerificationEmail()
    const token = registeredEmail!.verificationUrl.split('token=')[1]
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify-email',
      payload: { token }
    })

    sentEmails(app).clear()

    const alreadyVerifiedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify/resend',
      payload: { email }
    })
    expect(alreadyVerifiedRes.statusCode).toBe(200)
    expect(lastVerificationEmail(app)).toBeNull()
  })

  it('validates email format on resend', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/verify/resend',
      payload: { email: 'invalid-email-format' }
    })
    expect(res.statusCode).toBe(400)
  })
})
