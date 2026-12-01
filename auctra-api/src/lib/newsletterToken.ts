import { createHmac, timingSafeEqual } from 'node:crypto'
import { getAuthConfig } from '../config/auth'
import { env } from '../config/env'
import { NEWSLETTER_CONFIG } from '../config/newsletter'

/** Dedicated secret if set; otherwise the login signing secret (never a hardcoded value). */
function getUnsubscribeSecret(): string {
  return env.NEWSLETTER_UNSUBSCRIBE_SECRET || getAuthConfig().signingSecret
}

export type UnsubscribeTokenPayload = {
  subscriptionId: string
  version: number
  issuedAt: number
}

export type VerifyUnsubscribeTokenResult =
  | { valid: true; payload: UnsubscribeTokenPayload }
  | { valid: false; reason: 'malformed' | 'invalid_signature' | 'expired' }

/**
 * Creates a signed, stateless unsubscribe token containing subscriptionId, version, and issuedAt.
 */
export function signUnsubscribeToken(
  subscriptionId: string,
  version: number,
  issuedAt: number = Math.floor(Date.now() / 1000)
): string {
  const secret = getUnsubscribeSecret()
  const data = `${subscriptionId}.${version}.${issuedAt}`
  const signature = createHmac('sha256', secret)
    .update(data)
    .digest('base64url')
  const combined = `${data}.${signature}`
  return Buffer.from(combined, 'utf8').toString('base64url')
}

/**
 * Verifies the HMAC signature and timestamp of an unsubscribe token without database lookups.
 */
export function verifyUnsubscribeToken(
  token: string,
  maxAgeSeconds: number = NEWSLETTER_CONFIG.unsubscribeTokenTtlSeconds
): VerifyUnsubscribeTokenResult {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'malformed' }
  }

  let raw: string
  try {
    raw = Buffer.from(token, 'base64url').toString('utf8')
  } catch {
    return { valid: false, reason: 'malformed' }
  }

  const parts = raw.split('.')
  if (parts.length !== 4) {
    return { valid: false, reason: 'malformed' }
  }

  const [subscriptionId, versionStr, issuedAtStr, signature] = parts
  const version = parseInt(versionStr, 10)
  const issuedAt = parseInt(issuedAtStr, 10)

  if (!subscriptionId || Number.isNaN(version) || Number.isNaN(issuedAt)) {
    return { valid: false, reason: 'malformed' }
  }

  const secret = getUnsubscribeSecret()
  const data = `${subscriptionId}.${version}.${issuedAt}`
  const expectedSig = createHmac('sha256', secret)
    .update(data)
    .digest('base64url')

  const sigBuf = Buffer.from(signature)
  const expectedBuf = Buffer.from(expectedSig)

  if (
    sigBuf.length !== expectedBuf.length ||
    !timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'invalid_signature' }
  }

  const nowSec = Math.floor(Date.now() / 1000)
  if (nowSec - issuedAt > maxAgeSeconds) {
    return { valid: false, reason: 'expired' }
  }

  return {
    valid: true,
    payload: {
      subscriptionId,
      version,
      issuedAt
    }
  }
}
