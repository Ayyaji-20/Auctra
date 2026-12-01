import { randomUUID } from 'node:crypto'
import { PublishCommand } from '@aws-sdk/client-sns'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import { resetAuthRateLimits } from '../../src/lib/rateLimit'
import { accessAuthHeader, deleteTestUser } from '../helpers/authSession'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { sentEmails } from '../helpers/sentEmails'
import { testEmail } from '../helpers/testDatabase'

const { snsSendMock } = vi.hoisted(() => ({
  snsSendMock: vi.fn()
}))

vi.mock('../../src/infra/sns', () => ({
  getSnsClient: () => ({ send: snsSendMock }),
  closeSnsClient: vi.fn()
}))

type OtpSendData = {
  requestId: string
  expiresInSeconds: number
  resendAfterSeconds: number
}

type OtpTokensData = {
  accessToken: string
  refreshToken: string
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function extractOtpCode(message: string): string {
  const match = message.match(/\b(\d{6})\b/)
  if (!match) {
    throw new Error(`Could not extract 6-digit OTP code from: ${message}`)
  }
  return match[1]
}

function wrongOtpCode(realCode: string): string {
  return realCode === '000000' ? '111111' : '000000'
}

async function sendOtp(app: TestApp, payload: unknown) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/otp/send',
    headers: { 'content-type': 'application/json' },
    payload: payload as Record<string, unknown>
  })
}

async function verifyOtp(app: TestApp, payload: unknown) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/auth/otp/verify',
    headers: { 'content-type': 'application/json' },
    payload: payload as Record<string, unknown>
  })
}

function lastSnsSms(): { phoneNumber: string; message: string } {
  const lastCall = snsSendMock.mock.calls.at(-1)?.[0]
  expect(lastCall).toBeInstanceOf(PublishCommand)
  const cmd = lastCall as PublishCommand
  return {
    phoneNumber: cmd.input.PhoneNumber ?? '',
    message: cmd.input.Message ?? ''
  }
}

async function sendAndExtractEmailOtp(app: TestApp, email: string) {
  const response = await sendOtp(app, {
    channel: 'EMAIL',
    destination: email
  })
  const body = expectSuccessEnvelope(response, 200)
  const data = body.data as OtpSendData
  const sent = sentEmails(app).lastTo(email.trim().toLowerCase())
  expect(sent).not.toBeNull()
  return {
    ...data,
    code: extractOtpCode(sent!.textContent)
  }
}

async function sendAndExtractSmsOtp(app: TestApp, phone: string) {
  const response = await sendOtp(app, {
    channel: 'SMS',
    destination: phone
  })
  const body = expectSuccessEnvelope(response, 200)
  const data = body.data as OtpSendData
  const sms = lastSnsSms()
  expect(sms.phoneNumber).toBe(phone)
  return {
    ...data,
    code: extractOtpCode(sms.message)
  }
}

async function clearCooldownBucket(
  app: TestApp,
  channel: string,
  destination: string
) {
  await app.prisma.authRateLimitBucket.deleteMany({
    where: { key: `otp-send:${channel}:${destination}` }
  })
}

describe('OTP authentication APIs', () => {
  let app!: TestApp

  beforeAll(async () => {
    app = await buildTestApp()
    await resetAuthRateLimits(app.prisma)
    await app.prisma.otpRequest.deleteMany({})
    snsSendMock.mockResolvedValue({ MessageId: 'mock-sns-message-id' })
  })

  afterEach(async () => {
    sentEmails(app).clear()
    snsSendMock.mockReset()
    snsSendMock.mockResolvedValue({ MessageId: 'mock-sns-message-id' })
    await resetAuthRateLimits(app.prisma)
    await app.prisma.otpRequest.deleteMany({})
  })

  afterAll(async () => {
    await app.close()
  })

  describe('POST /api/v1/auth/otp/send', () => {
    it('sends an email OTP, activates DB request, and hides the code', async () => {
      const email = testEmail('otp-email-send')
      const rawEmail = `  ${email.toUpperCase()}  `

      const response = await sendOtp(app, {
        channel: 'EMAIL',
        destination: rawEmail
      })

      const body = expectSuccessEnvelope(response, 200)
      const data = body.data as OtpSendData

      expect(data.requestId).toMatch(UUID_PATTERN)
      expect(data.expiresInSeconds).toBeGreaterThan(0)
      expect(data.expiresInSeconds).toBeLessThanOrEqual(300)
      expect(data.resendAfterSeconds).toBe(30)
      expect(data).not.toHaveProperty('code')
      expect(data).not.toHaveProperty('destination')

      const sent = sentEmails(app).lastTo(email)
      expect(sent).not.toBeNull()
      expect(sent?.subject).toBe('Your Auctra verification code')
      expect(extractOtpCode(sent!.textContent)).toMatch(/^\d{6}$/)

      const dbRow = await app.prisma.otpRequest.findUnique({
        where: { id: data.requestId }
      })
      expect(dbRow).toMatchObject({
        id: data.requestId,
        channel: 'EMAIL',
        destination: email,
        status: 'ACTIVE',
        attemptCount: 0
      })
    })

    it('normalizes phone number and dispatches SMS OTP via SNS', async () => {
      const response = await sendOtp(app, {
        channel: 'SMS',
        destination: '+91 98765-43210'
      })

      const body = expectSuccessEnvelope(response, 200)
      const data = body.data as OtpSendData

      expect(data).not.toHaveProperty('destination')
      expect(snsSendMock).toHaveBeenCalledTimes(1)

      const sms = lastSnsSms()
      expect(sms.phoneNumber).toBe('+919876543210')
      expect(extractOtpCode(sms.message)).toMatch(/^\d{6}$/)

      const dbRow = await app.prisma.otpRequest.findUnique({
        where: { id: data.requestId }
      })
      expect(dbRow).toMatchObject({
        channel: 'SMS',
        destination: '+919876543210',
        status: 'ACTIVE'
      })
    })

    it('rejects invalid request body with field-level details', async () => {
      const response = await sendOtp(app, {
        channel: 'WHATSAPP',
        destination: ''
      })

      const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
      expect(body.error.message).toBe('Validation failed')
      expect(body.error.details).toEqual(
        expect.arrayContaining([
          {
            path: 'channel',
            message: "Channel must be either 'SMS' or 'EMAIL'"
          },
          { path: 'destination', message: 'Destination is required' }
        ])
      )
    })

    it('rejects non-E.164 phone numbers with 400 INVALID_DESTINATION', async () => {
      const response = await sendOtp(app, {
        channel: 'SMS',
        destination: '9876543210'
      })

      expectErrorEnvelope(response, 400, 'INVALID_DESTINATION')
      expect(snsSendMock).not.toHaveBeenCalled()
    })

    it('enforces per-destination cooldown within the cooldown window', async () => {
      const phone = '+919800011122'
      const first = await sendOtp(app, { channel: 'SMS', destination: phone })
      expectSuccessEnvelope(first, 200)

      const second = await sendOtp(app, { channel: 'SMS', destination: phone })
      expectErrorEnvelope(second, 429, 'OTP_COOLDOWN')
      expect(snsSendMock).toHaveBeenCalledTimes(1)

      // Different destination is unaffected by the first destination's cooldown
      const other = await sendOtp(app, {
        channel: 'SMS',
        destination: '+919800011123'
      })
      expectSuccessEnvelope(other, 200)
    })

    it('invalidates previous OTP requests when resending after cooldown', async () => {
      const email = testEmail('otp-resend-invalidate')
      const first = await sendAndExtractEmailOtp(app, email)

      await clearCooldownBucket(app, 'EMAIL', email)
      const second = await sendAndExtractEmailOtp(app, email)

      expect(second.requestId).not.toBe(first.requestId)
      const oldRow = await app.prisma.otpRequest.findUnique({
        where: { id: first.requestId }
      })
      const newRow = await app.prisma.otpRequest.findUnique({
        where: { id: second.requestId }
      })
      expect(oldRow).toBeNull()
      expect(newRow?.status).toBe('ACTIVE')

      // Old OTP can no longer be verified
      const oldVerify = await verifyOtp(app, {
        requestId: first.requestId,
        code: first.code
      })
      expectErrorEnvelope(oldVerify, 400, 'OTP_INVALID')
    })

    it('cleans up pending OTP and skips cooldown when SNS fails', async () => {
      const phone = '+919811122233'
      snsSendMock.mockRejectedValueOnce(new Error('SNS unavailable'))

      const failed = await sendOtp(app, { channel: 'SMS', destination: phone })
      expectErrorEnvelope(failed, 400, 'OTP_DELIVERY_FAILED')

      const remaining = await app.prisma.otpRequest.findMany({
        where: { destination: phone }
      })
      expect(remaining).toHaveLength(0)

      // No cooldown was recorded on failed delivery, so immediate retry succeeds
      const retry = await sendOtp(app, { channel: 'SMS', destination: phone })
      expectSuccessEnvelope(retry, 200)
    })

    it('cleans up pending OTP and skips cooldown when email delivery fails', async () => {
      const email = testEmail('otp-email-fail')
      const spy = vi
        .spyOn(app.infra.email, 'sendEmail')
        .mockRejectedValueOnce(new Error('SES unavailable'))

      try {
        const failed = await sendOtp(app, {
          channel: 'EMAIL',
          destination: email
        })
        expectErrorEnvelope(failed, 400, 'OTP_DELIVERY_FAILED')

        const remaining = await app.prisma.otpRequest.findMany({
          where: { destination: email }
        })
        expect(remaining).toHaveLength(0)

        const retry = await sendOtp(app, {
          channel: 'EMAIL',
          destination: email
        })
        expectSuccessEnvelope(retry, 200)
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('POST /api/v1/auth/otp/verify', () => {
    it('rejects malformed requestId or non-6-digit code', async () => {
      const response = await verifyOtp(app, {
        requestId: 'not-a-uuid',
        code: '12ab'
      })

      const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
      expect(body.error.details).toEqual(
        expect.arrayContaining([
          { path: 'requestId', message: 'Request ID must be a valid UUID' },
          {
            path: 'code',
            message: 'Verification code must be exactly 6 digits'
          }
        ])
      )
    })

    it('creates a customer on first SMS OTP verify, authenticates /me, and prevents replay', async () => {
      const phone = '+919822233344'
      const sent = await sendAndExtractSmsOtp(app, phone)

      const verifyRes = await verifyOtp(app, {
        requestId: sent.requestId,
        code: sent.code
      })
      const verifyBody = expectSuccessEnvelope(verifyRes, 200)
      const tokens = verifyBody.data as OtpTokensData

      expect(tokens.accessToken.startsWith('at_')).toBe(true)
      expect(tokens.refreshToken.startsWith('rt_')).toBe(true)

      const identity = await app.prisma.authIdentity.findUnique({
        where: {
          provider_providerIdentifier: {
            provider: 'PHONE',
            providerIdentifier: phone
          }
        },
        include: { user: true }
      })

      expect(identity).not.toBeNull()
      expect(identity!.user).toMatchObject({
        phone,
        email: null,
        userType: 'CUSTOMER',
        isPhoneVerified: true,
        isEmailVerified: false,
        status: 'ACTIVE'
      })
      expect(identity!.user.phoneVerifiedAt).not.toBeNull()

      try {
        // Consumed OTP row should be deleted
        const otpRow = await app.prisma.otpRequest.findUnique({
          where: { id: sent.requestId }
        })
        expect(otpRow).toBeNull()

        // Issued accessToken works on protected endpoint
        const meRes = await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: accessAuthHeader(tokens.accessToken)
        })
        const meBody = expectSuccessEnvelope(meRes, 200)
        expect(meBody.data).toMatchObject({
          id: identity!.userId,
          phone,
          email: null
        })

        // Replay of the same OTP request must fail
        const replay = await verifyOtp(app, {
          requestId: sent.requestId,
          code: sent.code
        })
        expectErrorEnvelope(replay, 400, 'OTP_INVALID')
      } finally {
        await deleteTestUser(app.prisma, identity!.userId)
      }
    })

    it('creates a customer on first Email OTP verify and verifies email', async () => {
      const email = testEmail('otp-email-signup')
      const sent = await sendAndExtractEmailOtp(app, email)

      const verifyRes = await verifyOtp(app, {
        requestId: sent.requestId,
        code: sent.code
      })
      const tokens = expectSuccessEnvelope(verifyRes, 200).data as OtpTokensData
      expect(tokens.accessToken.startsWith('at_')).toBe(true)

      const identity = await app.prisma.authIdentity.findUnique({
        where: {
          provider_providerIdentifier: {
            provider: 'EMAIL',
            providerIdentifier: email
          }
        },
        include: { user: true }
      })

      expect(identity).not.toBeNull()
      expect(identity!.user).toMatchObject({
        email,
        phone: null,
        userType: 'CUSTOMER',
        isEmailVerified: true,
        isPhoneVerified: false
      })
      expect(identity!.user.emailVerifiedAt).not.toBeNull()

      await deleteTestUser(app.prisma, identity!.userId)
    })

    it('reuses existing user on subsequent OTP login and updates lastLoginAt', async () => {
      const email = testEmail('otp-existing-login')
      const firstOtp = await sendAndExtractEmailOtp(app, email)
      expectSuccessEnvelope(
        await verifyOtp(app, {
          requestId: firstOtp.requestId,
          code: firstOtp.code
        }),
        200
      )

      const identity = await app.prisma.authIdentity.findUnique({
        where: {
          provider_providerIdentifier: {
            provider: 'EMAIL',
            providerIdentifier: email
          }
        },
        include: { user: true }
      })
      expect(identity).not.toBeNull()

      try {
        await clearCooldownBucket(app, 'EMAIL', email)
        const secondOtp = await sendAndExtractEmailOtp(app, email)
        const secondVerify = await verifyOtp(app, {
          requestId: secondOtp.requestId,
          code: secondOtp.code
        })
        expectSuccessEnvelope(secondVerify, 200)

        const users = await app.prisma.user.findMany({ where: { email } })
        expect(users).toHaveLength(1)
        expect(users[0].id).toBe(identity!.userId)
        expect(users[0].lastLoginAt).not.toBeNull()
      } finally {
        await deleteTestUser(app.prisma, identity!.userId)
      }
    })

    it('rejects unknown, expired, and PENDING_SEND OTP requests with OTP_INVALID', async () => {
      const unknown = await verifyOtp(app, {
        requestId: randomUUID(),
        code: '123456'
      })
      expectErrorEnvelope(unknown, 400, 'OTP_INVALID')

      const email = testEmail('otp-expired')
      const expiredOtp = await sendAndExtractEmailOtp(app, email)
      await app.prisma.otpRequest.update({
        where: { id: expiredOtp.requestId },
        data: { expiresAt: new Date(Date.now() - 1000) }
      })

      const expiredRes = await verifyOtp(app, {
        requestId: expiredOtp.requestId,
        code: expiredOtp.code
      })
      expectErrorEnvelope(expiredRes, 400, 'OTP_INVALID')

      await clearCooldownBucket(app, 'EMAIL', email)
      const pendingOtp = await sendAndExtractEmailOtp(app, email)
      await app.prisma.otpRequest.update({
        where: { id: pendingOtp.requestId },
        data: { status: 'PENDING_SEND' }
      })

      const pendingRes = await verifyOtp(app, {
        requestId: pendingOtp.requestId,
        code: pendingOtp.code
      })
      expectErrorEnvelope(pendingRes, 400, 'OTP_INVALID')
    })

    it('tracks wrong attempts and marks OTP exhausted after 5 failures', async () => {
      const email = testEmail('otp-exhaust')
      const sent = await sendAndExtractEmailOtp(app, email)
      const wrongCode = wrongOtpCode(sent.code)

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const res = await verifyOtp(app, {
          requestId: sent.requestId,
          code: wrongCode
        })
        const body = expectErrorEnvelope(res, 400, 'OTP_INCORRECT')
        expect(body.error.message).toContain(
          `${5 - attempt} attempt(s) remaining.`
        )
      }

      // 5th incorrect attempt exhausts the OTP
      const fifth = await verifyOtp(app, {
        requestId: sent.requestId,
        code: wrongCode
      })
      expectErrorEnvelope(fifth, 400, 'OTP_EXHAUSTED')

      const dbRow = await app.prisma.otpRequest.findUnique({
        where: { id: sent.requestId }
      })
      expect(dbRow).toMatchObject({
        status: 'EXHAUSTED',
        attemptCount: 5
      })

      // Even the real code must be rejected with OTP_EXHAUSTED once exhausted
      const afterExhaustion = await verifyOtp(app, {
        requestId: sent.requestId,
        code: sent.code
      })
      expectErrorEnvelope(afterExhaustion, 400, 'OTP_EXHAUSTED')
    })

    it('enforces destination-level verification limit across resends', async () => {
      const email = testEmail('otp-verify-restricted')

      // Exhaust two consecutive OTP requests (5 failures * 2 = 10 failures)
      for (let round = 0; round < 2; round += 1) {
        await clearCooldownBucket(app, 'EMAIL', email)
        const sent = await sendAndExtractEmailOtp(app, email)
        const wrongCode = wrongOtpCode(sent.code)

        for (let i = 0; i < 4; i += 1) {
          expectErrorEnvelope(
            await verifyOtp(app, {
              requestId: sent.requestId,
              code: wrongCode
            }),
            400,
            'OTP_INCORRECT'
          )
        }
        expectErrorEnvelope(
          await verifyOtp(app, { requestId: sent.requestId, code: wrongCode }),
          400,
          'OTP_EXHAUSTED'
        )
      }

      // 3rd OTP request should be blocked during verify even with the real code
      await clearCooldownBucket(app, 'EMAIL', email)
      const third = await sendAndExtractEmailOtp(app, email)
      const restricted = await verifyOtp(app, {
        requestId: third.requestId,
        code: third.code
      })
      expectErrorEnvelope(restricted, 400, 'OTP_VERIFY_RESTRICTED')
    })

    it('rejects disabled users with 403 ACCOUNT_DISABLED', async () => {
      const email = testEmail('otp-disabled-user')
      const first = await sendAndExtractEmailOtp(app, email)
      expectSuccessEnvelope(
        await verifyOtp(app, { requestId: first.requestId, code: first.code }),
        200
      )

      const user = await app.prisma.user.findUnique({ where: { email } })
      expect(user).not.toBeNull()

      await app.prisma.user.update({
        where: { id: user!.id },
        data: { status: 'DISABLED' }
      })

      try {
        await clearCooldownBucket(app, 'EMAIL', email)
        const second = await sendAndExtractEmailOtp(app, email)
        const verifyRes = await verifyOtp(app, {
          requestId: second.requestId,
          code: second.code
        })
        expectErrorEnvelope(verifyRes, 403, 'ACCOUNT_DISABLED')
      } finally {
        await deleteTestUser(app.prisma, user!.id)
      }
    })
  })
})
