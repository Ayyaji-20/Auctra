import type { AuthProvider } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { env } from '../../config/env'
import {
  createUserWithIdentity,
  findIdentityByProvider
} from '../../dao/authIdentity.dao'
import {
  deleteActiveOtpRequestById,
  exhaustOtpRequest,
  findOtpRequestById,
  incrementOtpAttempt
} from '../../dao/otpRequest.dao'
import { updateUserById } from '../../dao/user.dao'
import { BadRequestError, ForbiddenError } from '../../http/errors'
import type {
  AuthTokensOut,
  OtpVerifyInput
} from '../../interfaces/auth.interface'
import { verifyOtpDigest } from '../../lib/otp'
import { isRateLimited, recordRateLimitHit } from '../../lib/rateLimit'
import { createSessionWithTokens } from './session.service'

function otpSecret(): string {
  return (
    env.OTP_SIGNING_SECRET ?? env.JWT_SECRET ?? 'dev-only-otp-secret-change-me'
  )
}

function verifyRateLimitKey(channel: string, destination: string): string {
  return `otp-verify:${channel}:${destination}`
}

function channelToProvider(channel: string): AuthProvider {
  return channel === 'SMS' ? 'PHONE' : 'EMAIL'
}

export async function verifyOtp(
  fastify: FastifyInstance,
  input: OtpVerifyInput
): Promise<AuthTokensOut> {
  const db = fastify.prisma

  // 1. Load the OTP request
  const otpReq = await findOtpRequestById(db, input.requestId)

  if (!otpReq || otpReq.expiresAt <= new Date()) {
    throw new BadRequestError(
      'Invalid or expired verification code.',
      'OTP_INVALID'
    )
  }

  if (
    otpReq.status === 'EXHAUSTED' ||
    otpReq.attemptCount >= env.OTP_MAX_ATTEMPTS
  ) {
    throw new BadRequestError(
      'Too many incorrect attempts. Please request a new code.',
      'OTP_EXHAUSTED'
    )
  }

  if (otpReq.status !== 'ACTIVE') {
    throw new BadRequestError(
      'Invalid or expired verification code.',
      'OTP_INVALID'
    )
  }

  // 2. Check destination-based verification limit across resends
  const vrKey = verifyRateLimitKey(otpReq.channel, otpReq.destination)
  const isVerifyLimited = await isRateLimited(
    db,
    vrKey,
    env.OTP_MAX_ATTEMPTS * 2
  )
  if (isVerifyLimited) {
    throw new BadRequestError(
      'Too many failed attempts. Please try again later.',
      'OTP_VERIFY_RESTRICTED'
    )
  }

  // 3. Constant-time digest verification
  const isMatch = verifyOtpDigest(
    otpReq.id,
    otpReq.channel,
    otpReq.destination,
    input.code,
    otpReq.codeDigest,
    otpSecret()
  )

  if (!isMatch) {
    // Increment attempt count on the request
    await incrementOtpAttempt(db, otpReq.id)
    // Record against destination-level verification failure window (10 min)
    await recordRateLimitHit(db, vrKey, 10 * 60 * 1000)

    const nextCount = otpReq.attemptCount + 1
    if (nextCount >= env.OTP_MAX_ATTEMPTS) {
      await exhaustOtpRequest(db, otpReq.id)
      throw new BadRequestError(
        'Too many incorrect attempts. Please request a new code.',
        'OTP_EXHAUSTED'
      )
    }

    const remaining = env.OTP_MAX_ATTEMPTS - nextCount
    throw new BadRequestError(
      `Incorrect code. ${remaining} attempt(s) remaining.`,
      'OTP_INCORRECT'
    )
  }

  // 4. Correct code: execute account resolution & session creation in ONE transaction
  const provider = channelToProvider(otpReq.channel)

  const tokens = await db.$transaction(async (tx) => {
    // Find existing identity or create new user + identity
    const existingIdentity = await findIdentityByProvider(
      tx as any,
      provider,
      otpReq.destination
    )

    let userId: string

    if (existingIdentity) {
      if (existingIdentity.user.status === 'DISABLED') {
        throw new ForbiddenError('Account is disabled', 'ACCOUNT_DISABLED')
      }
      userId = existingIdentity.userId
      await updateUserById(tx as any, userId, { lastLoginAt: new Date() })
    } else {
      const newUser = await createUserWithIdentity(tx as any, {
        provider,
        providerIdentifier: otpReq.destination,
        displayName: null,
        phone: otpReq.channel === 'SMS' ? otpReq.destination : null,
        email: otpReq.channel === 'EMAIL' ? otpReq.destination : null
      })
      userId = newUser.id
    }

    // 4b. Atomically delete the OTP request row (consumed) — prevents concurrent race conditions
    const deleted = await deleteActiveOtpRequestById(tx as any, otpReq.id)
    if (deleted.count !== 1) {
      throw new BadRequestError(
        'Verification code has already been used or expired.',
        'OTP_INVALID'
      )
    }

    // 4c. Create session & return access + refresh tokens
    return createSessionWithTokens(tx as any, userId)
  })

  // 5. Tokens are issued only after transaction commits
  return tokens
}
