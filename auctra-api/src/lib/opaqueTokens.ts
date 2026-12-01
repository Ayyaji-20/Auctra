import { createHmac, randomBytes } from 'node:crypto'
import { getAuthConfig } from '../config/auth'

/**
 * Random bearer tokens handed to a user once (refresh, email verification, password reset).
 * The prefix makes a leaked token recognisable. Email and reset tokens are stored only as
 * an HMAC, so a database leak does not expose usable tokens.
 */
function randomToken(prefix: string): string {
  return `${prefix}${randomBytes(32).toString('base64url')}`
}

function hmacToken(token: string): string {
  const { signingSecret } = getAuthConfig()
  return createHmac('sha256', signingSecret).update(token).digest('hex')
}

export function generateRefreshToken(): string {
  return randomToken('rt_')
}

export function generateEmailVerificationToken(): string {
  return randomToken('evt_')
}

export function hashEmailVerificationToken(token: string): string {
  return hmacToken(token)
}

export function generatePasswordResetToken(): string {
  return randomToken('prt_')
}

export function hashPasswordResetToken(token: string): string {
  return hmacToken(token)
}
