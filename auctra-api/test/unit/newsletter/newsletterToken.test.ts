import { describe, expect, it } from 'vitest'
import {
  signUnsubscribeToken,
  verifyUnsubscribeToken
} from '../../../src/lib/newsletterToken'

describe('newsletterToken (HMAC Stateless Unsubscribe Tokens)', () => {
  const subscriptionId = 'b8d4f0c2-7b19-4b72-a63e-324d55b0a345'
  const version = 1

  it('generates a valid signed token that successfully verifies', () => {
    const token = signUnsubscribeToken(subscriptionId, version)
    expect(typeof token).toBe('string')
    expect(token.length).toBeGreaterThan(20)

    const verification = verifyUnsubscribeToken(token)
    expect(verification.valid).toBe(true)
    if (verification.valid) {
      expect(verification.payload.subscriptionId).toBe(subscriptionId)
      expect(verification.payload.version).toBe(version)
    }
  })

  it('rejects tampered tokens', () => {
    const token = signUnsubscribeToken(subscriptionId, version)
    // Tamper with one character in the base64url string
    const tampered = token.slice(0, -4) + 'abcd'

    const verification = verifyUnsubscribeToken(tampered)
    expect(verification.valid).toBe(false)
  })

  it('rejects expired tokens', () => {
    const twoHoursAgo = Math.floor(Date.now() / 1000) - 7200
    const expiredToken = signUnsubscribeToken(
      subscriptionId,
      version,
      twoHoursAgo
    )

    // Verify with a 1-hour max age limit
    const verification = verifyUnsubscribeToken(expiredToken, 3600)
    expect(verification.valid).toBe(false)
    if (!verification.valid) {
      expect(verification.reason).toBe('expired')
    }
  })

  it('rejects malformed strings', () => {
    expect(verifyUnsubscribeToken('not-a-token').valid).toBe(false)
    expect(verifyUnsubscribeToken('').valid).toBe(false)
  })
})
