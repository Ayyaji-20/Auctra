import { randomUUID } from 'node:crypto'
import { PublishCommand } from '@aws-sdk/client-sns'
import type { FastifyInstance } from 'fastify'
import { env } from '../../config/env'
import {
  activateOtpRequest,
  createOtpRequest,
  deleteOtpRequestById,
  deletePreviousOtpRequests,
  findCurrentOtpByDestination
} from '../../dao/otpRequest.dao'
import { BadRequestError, RateLimitError } from '../../http/errors'
import { getSnsClient } from '../../infra/sns'
import type { OtpSendInput, OtpSendOut } from '../../interfaces/auth.interface'
import { computeOtpDigest, generateOtpCode } from '../../lib/otp'
import { normalizePhone } from '../../lib/phoneNormalization'
import { isRateLimited, recordRateLimitHit } from '../../lib/rateLimit'

function otpSecret(): string {
  return (
    env.OTP_SIGNING_SECRET ?? env.JWT_SECRET ?? 'dev-only-otp-secret-change-me'
  )
}

function cooldownKey(channel: string, destination: string): string {
  return `otp-send:${channel}:${destination}`
}

export async function sendOtp(
  fastify: FastifyInstance,
  input: OtpSendInput
): Promise<OtpSendOut> {
  const channel = input.channel

  // 1. Normalize destination
  const destination =
    channel === 'SMS'
      ? normalizePhone(input.destination)
      : input.destination.trim().toLowerCase()

  const cdKey = cooldownKey(channel, destination)

  // 2. Cooldown check: max 1 send per 30s window (reusing auth_rate_limit_buckets)
  const isCooldownActive = await isRateLimited(fastify.prisma, cdKey, 1)

  if (isCooldownActive) {
    const current = await findCurrentOtpByDestination(
      fastify.prisma,
      channel,
      destination
    )
    const elapsedSeconds = current
      ? Math.floor((Date.now() - new Date(current.createdAt).getTime()) / 1000)
      : 0
    const retryAfter = Math.max(1, env.OTP_COOLDOWN_SECONDS - elapsedSeconds)

    throw Object.assign(
      new RateLimitError(
        'Please wait before requesting another code.',
        'OTP_COOLDOWN'
      ),
      { retryAfterSeconds: retryAfter }
    )
  }

  // 3. Generate 6-digit OTP and keyed digest
  const requestId = randomUUID()
  const code = generateOtpCode(6)
  const expiresAt = new Date(Date.now() + env.OTP_TTL_SECONDS * 1000)
  const codeDigest = computeOtpDigest(
    requestId,
    channel,
    destination,
    code,
    otpSecret()
  )

  // 4. Save request in database with status PENDING_SEND
  await createOtpRequest(fastify.prisma, {
    id: requestId,
    channel,
    destination,
    codeDigest,
    expiresAt
  })

  // 5. Deliver OTP via provider outside of any DB transaction
  try {
    if (env.NODE_ENV === 'development') {
      fastify.log.info(
        { destination, code, channel, requestId },
        'DEV ONLY: Generated OTP Code'
      )
    }

    if (channel === 'SMS') {
      try {
        await getSnsClient().send(
          new PublishCommand({
            PhoneNumber: destination,
            Message: `Your Auctra verification code is: ${code}. Valid for 5 minutes.`
          })
        )
      } catch (snsErr) {
        if (env.NODE_ENV === 'development') {
          fastify.log.warn(
            { destination, code, err: (snsErr as Error).message },
            'DEV ONLY: SNS delivery failed or LocalStack not running; proceeding with dev OTP.'
          )
        } else {
          throw snsErr
        }
      }
    } else {
      // Channel is EMAIL: delivery via existing SES email provider
      try {
        await fastify.infra.email.sendEmail(
          {
            recipientEmail: destination,
            subject: 'Your Auctra verification code',
            textContent: `Your Auctra verification code is: ${code}. Valid for 5 minutes. Do not share this with anyone.`,
            htmlContent: `<p>Your Auctra verification code is: <strong>${code}</strong></p><p>Valid for 5 minutes. Do not share this with anyone.</p>`
          },
          'TRANSACTIONAL'
        )
      } catch (emailErr) {
        if (env.NODE_ENV === 'development') {
          fastify.log.warn(
            { destination, code, err: (emailErr as Error).message },
            'DEV ONLY: SES delivery failed or LocalStack not running; proceeding with dev OTP.'
          )
        } else {
          throw emailErr
        }
      }
    }

    // 6. Provider accepted: activate the matching request and invalidate any older ones
    await activateOtpRequest(fastify.prisma, requestId)
    await deletePreviousOtpRequests(
      fastify.prisma,
      channel,
      destination,
      requestId
    )

    // 7. Only record cooldown on SUCCESSFUL delivery
    await recordRateLimitHit(
      fastify.prisma,
      cdKey,
      env.OTP_COOLDOWN_SECONDS * 1000
    )
  } catch (err) {
    // Provider rejected: delete the pending request so it cannot be used
    await deleteOtpRequestById(fastify.prisma, requestId).catch(() => {})
    fastify.log.error(
      { err, requestId, channel },
      'OTP provider delivery failed'
    )
    throw new BadRequestError(
      'Failed to send verification code. Please try again.',
      'OTP_DELIVERY_FAILED'
    )
  }

  // 8. Return response without the OTP code, calculating exact remaining seconds
  const remainingExpires = Math.max(
    1,
    Math.floor((expiresAt.getTime() - Date.now()) / 1000)
  )

  return {
    requestId,
    expiresInSeconds: remainingExpires,
    resendAfterSeconds: env.OTP_COOLDOWN_SECONDS
  }
}
