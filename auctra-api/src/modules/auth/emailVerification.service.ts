import type { FastifyInstance } from 'fastify'
import { BadRequestError, RateLimitError } from '../../http/errors'
import { isAuthRateLimited, recordAuthFailure } from '../../lib/rateLimit'
import {
  generateEmailVerificationToken,
  hashEmailVerificationToken
} from '../../lib/opaqueTokens'
import {
  consumeEmailVerificationToken,
  createEmailVerificationToken,
  findEmailVerificationTokenByHashWithUser,
  invalidateActiveEmailVerificationTokensForUser
} from '../../dao/emailVerificationToken.dao'
import { findUserByEmail, updateUserById } from '../../dao/user.dao'
import { sendAccountVerificationEmail } from '../email/email.service'
import { env } from '../../config/env'
import { NEWSLETTER_CONFIG } from '../../config/newsletter'

function requireApiPublicUrl(): string {
  if (!env.API_PUBLIC_URL) {
    throw new Error('API_PUBLIC_URL is not configured')
  }
  return env.API_PUBLIC_URL.replace(/\/+$/, '')
}

const verificationPageShell = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Verify your email</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <p id="status" style="margin:0;padding:24px;text-align:center;font-size:20px;font-weight:600;color:#0b3a40;">STATUS</p>
</body>
</html>`

export function renderEmailVerificationPage(token: string): string {
  if (!token) {
    return verificationPageShell.replace(
      'STATUS',
      'This verification link is not valid'
    )
  }

  const page = verificationPageShell.replace('STATUS', 'Verifying your email…')
  return page.replace(
    '</body>',
    `<script>
    const token = ${JSON.stringify(token)};
    const status = document.getElementById('status');
    fetch('/api/v1/auth/verify-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ token })
    }).then(async (response) => {
      const body = await response.json().catch(() => null);
      if (response.ok && body && body.success) {
        status.textContent = 'Email verified successfully!';
        return;
      }
      const message = body && body.error && body.error.message
        ? body.error.message
        : 'This verification link is not valid';
      status.textContent = message;
    }).catch(() => {
      status.textContent = 'This verification link is not valid';
    });
  </script>
</body>`
  )
}

export async function issueAndSendEmailVerification(
  fastify: FastifyInstance,
  user: { id: string; email: string; displayName: string }
): Promise<void> {
  const rawToken = generateEmailVerificationToken()
  const tokenHash = hashEmailVerificationToken(rawToken)
  const validityMinutes = NEWSLETTER_CONFIG.emailVerificationTtlMin
  const expiresAt = new Date(Date.now() + validityMinutes * 60 * 1000)

  await createEmailVerificationToken(fastify.prisma, {
    userId: user.id,
    tokenHash,
    expiresAt
  })

  const verificationUrl = `${requireApiPublicUrl()}/api/v1/auth/verify-email?token=${encodeURIComponent(rawToken)}`

  if (env.NODE_ENV !== 'production') {
    fastify.log.info(
      { userId: user.id, verificationUrl, token: rawToken },
      'email verification link issued'
    )
  }

  try {
    await sendAccountVerificationEmail(fastify.infra.email, {
      to: user.email,
      displayName: user.displayName,
      verificationUrl,
      validityMinutes
    })
  } catch (error) {
    fastify.log.error(
      { err: error, userId: user.id },
      'failed to send account verification email'
    )
  }
}

export async function verifyEmail(
  fastify: FastifyInstance,
  rawToken: string
): Promise<{ success: boolean; email: string }> {
  if (!rawToken || typeof rawToken !== 'string') {
    throw new BadRequestError(
      'Verification token is required',
      'TOKEN_REQUIRED'
    )
  }

  const tokenHash = hashEmailVerificationToken(rawToken.trim())
  const tokenRecord = await findEmailVerificationTokenByHashWithUser(
    fastify.prisma,
    tokenHash
  )

  if (!tokenRecord) {
    throw new BadRequestError(
      'Invalid or expired verification token',
      'INVALID_TOKEN'
    )
  }

  const now = new Date()
  if (tokenRecord.user.isEmailVerified) {
    throw new BadRequestError('Email verified', 'ALREADY_VERIFIED')
  }
  if (tokenRecord.usedAt || tokenRecord.expiresAt < now) {
    throw new BadRequestError('This link is expired', 'TOKEN_EXPIRED')
  }

  await fastify.prisma.$transaction(async (tx) => {
    await consumeEmailVerificationToken(tx, tokenRecord.id, now)
    await updateUserById(tx, tokenRecord.userId, {
      isEmailVerified: true,
      emailVerifiedAt: now
    })
  })

  fastify.log.info(
    { userId: tokenRecord.userId },
    'user email verified successfully'
  )
  return {
    success: true,
    email: tokenRecord.user.email ?? ''
  }
}

function resendVerificationRateLimitKey(ip: string, email: string): string {
  return `resend-verification:${ip}:${email.trim().toLowerCase()}`
}

export async function resendEmailVerification(
  fastify: FastifyInstance,
  email: string,
  ip: string
): Promise<{ message: string }> {
  const normalizedEmail = email.trim().toLowerCase()
  const rateLimitKey = resendVerificationRateLimitKey(ip, normalizedEmail)

  if (await isAuthRateLimited(fastify.prisma, rateLimitKey)) {
    throw new RateLimitError('Too many requests', 'RATE_LIMITED')
  }

  await recordAuthFailure(fastify.prisma, rateLimitKey)

  const genericResponse = {
    message:
      'If an unverified account exists, a verification link has been sent.'
  }

  const user = await findUserByEmail(fastify.prisma, normalizedEmail)
  if (!user || user.isEmailVerified) {
    return genericResponse
  }

  await invalidateActiveEmailVerificationTokensForUser(
    fastify.prisma,
    user.id,
    new Date()
  )

  await issueAndSendEmailVerification(fastify, {
    id: user.id,
    email: user.email ?? email,
    displayName: user.displayName ?? ''
  })

  return genericResponse
}
