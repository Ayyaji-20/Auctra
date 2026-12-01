import type { FastifyInstance } from 'fastify'
import {
  BadRequestError,
  RateLimitError,
  UnauthorizedError
} from '../../http/errors'
import {
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure
} from '../../lib/rateLimit'
import {
  buildPasswordResetUrl,
  getPasswordResetSettings
} from '../../config/email'
import { env } from '../../config/env'
import { isNonProductionMode } from '../../config/mode'
import { hashSecret } from '../../lib/scraperCredential'
import {
  generatePasswordResetToken,
  hashPasswordResetToken
} from '../../lib/opaqueTokens'
import type { ForgotPasswordOut } from '../../interfaces/auth.interface'
import { sendPasswordResetEmail } from '../email/email.service'
import { findUserByEmail, updateUserById } from '../../dao/user.dao'
import { revokeActiveSessionsForUser } from '../../dao/humanSession.dao'
import {
  consumePasswordResetToken,
  createPasswordResetToken,
  findPasswordResetTokenByHash,
  findPasswordResetTokenByHashWithUser,
  invalidateActivePasswordResetTokensForUser
} from '../../dao/passwordResetToken.dao'

const FORGOT_PASSWORD_SUCCESS_MESSAGE =
  'Password reset link has been sent to your email.'

const RESET_SUCCESS_MESSAGE = 'Your password has been reset successfully.'

function forgotPasswordRateLimitKey(ip: string, email: string): string {
  return `forgot-password:${ip}:${email.trim().toLowerCase()}`
}

function resetPasswordRateLimitKey(ip: string): string {
  return `reset-password:${ip}`
}

export async function requestPasswordReset(
  fastify: FastifyInstance,
  email: string,
  ip: string
): Promise<ForgotPasswordOut> {
  const normalizedEmail = email.trim().toLowerCase()
  const rateLimitKey = forgotPasswordRateLimitKey(ip, normalizedEmail)

  if (await isAuthRateLimited(fastify.prisma, rateLimitKey)) {
    throw new RateLimitError('Too many requests', 'RATE_LIMITED')
  }

  const user = await findUserByEmail(fastify.prisma, normalizedEmail)

  if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
    fastify.log.info(
      { email: normalizedEmail },
      'Password reset requested for ineligible or non-existent account'
    )
    await clearAuthFailures(fastify.prisma, rateLimitKey)
    return { message: FORGOT_PASSWORD_SUCCESS_MESSAGE }
  }

  const resetSettings = getPasswordResetSettings()
  const token = generatePasswordResetToken()
  const tokenHash = hashPasswordResetToken(token)
  const now = new Date()
  const expiresAt = new Date(
    now.getTime() + resetSettings.passwordResetTtlMinutes * 60 * 1000
  )

  await invalidateActivePasswordResetTokensForUser(fastify.prisma, user.id, now)

  await createPasswordResetToken(fastify.prisma, {
    userId: user.id,
    tokenHash,
    expiresAt
  })

  const resetUrl = buildPasswordResetUrl(token)

  try {
    await sendPasswordResetEmail(fastify.infra.email, {
      to: user.email ?? normalizedEmail,
      resetUrl,
      validityMinutes: resetSettings.passwordResetTtlMinutes
    })
  } catch (emailError) {
    const message =
      emailError instanceof Error ? emailError.message : String(emailError)
    if (isNonProductionMode()) {
      fastify.log.warn(
        `Email sending failed (${message}), but continuing in ${env.NODE_ENV} mode`
      )
      fastify.log.info(`[DEV MODE] Password reset URL for ${normalizedEmail}:`)
      fastify.log.info(`[DEV MODE] ${resetUrl}`)
      fastify.log.info(`[DEV MODE] token: ${token}`)
    } else {
      throw emailError
    }
  }

  await clearAuthFailures(fastify.prisma, rateLimitKey)
  fastify.log.info({ userId: user.id }, 'password reset requested')

  return { message: FORGOT_PASSWORD_SUCCESS_MESSAGE }
}

export async function validatePasswordResetToken(
  fastify: FastifyInstance,
  token: string
): Promise<{ valid: boolean; message?: string }> {
  const tokenHash = hashPasswordResetToken(token)
  const resetRequest = await findPasswordResetTokenByHash(
    fastify.prisma,
    tokenHash
  )

  if (!resetRequest) {
    return { valid: false, message: 'Invalid or expired reset token.' }
  }
  if (resetRequest.usedAt) {
    return { valid: false, message: 'This reset token has already been used.' }
  }
  if (resetRequest.expiresAt <= new Date()) {
    return { valid: false, message: 'This reset token has expired.' }
  }

  return { valid: true }
}

export async function resetPasswordWithToken(
  fastify: FastifyInstance,
  token: string,
  password: string,
  ip: string
): Promise<{ message: string }> {
  const rateLimitKey = resetPasswordRateLimitKey(ip)
  if (await isAuthRateLimited(fastify.prisma, rateLimitKey)) {
    throw new RateLimitError('Too many requests', 'RATE_LIMITED')
  }

  const tokenHash = hashPasswordResetToken(token)
  const resetRequest = await findPasswordResetTokenByHashWithUser(
    fastify.prisma,
    tokenHash
  )

  if (!resetRequest) {
    await recordAuthFailure(fastify.prisma, rateLimitKey)
    throw new UnauthorizedError('Invalid or expired reset token.')
  }
  if (resetRequest.usedAt) {
    await recordAuthFailure(fastify.prisma, rateLimitKey)
    throw new UnauthorizedError('This reset token has already been used.')
  }
  if (resetRequest.expiresAt <= new Date()) {
    await recordAuthFailure(fastify.prisma, rateLimitKey)
    throw new UnauthorizedError('This reset token has expired.')
  }
  if (resetRequest.user.status !== 'ACTIVE') {
    throw new BadRequestError('User account is disabled', 'USER_DISABLED')
  }

  const passwordHash = await hashSecret(password)
  const now = new Date()

  await fastify.prisma.$transaction(async (tx) => {
    const consumed = await consumePasswordResetToken(tx, resetRequest.id, now)
    if (consumed.count !== 1) {
      throw new UnauthorizedError('This reset token has already been used.')
    }

    await updateUserById(tx, resetRequest.userId, { passwordHash })
    await revokeActiveSessionsForUser(tx, resetRequest.userId)
  })

  await clearAuthFailures(fastify.prisma, rateLimitKey)
  fastify.log.info({ userId: resetRequest.userId }, 'password reset completed')
  return { message: RESET_SUCCESS_MESSAGE }
}
