import { describe, expect, it } from 'vitest'
import {
  generateEmailVerificationToken,
  hashEmailVerificationToken
} from '../../../src/lib/opaqueTokens'

describe('emailVerificationToken', () => {
  it('generates secure random token with evt_ prefix', () => {
    const token1 = generateEmailVerificationToken()
    const token2 = generateEmailVerificationToken()

    expect(token1.startsWith('evt_')).toBe(true)
    expect(token2.startsWith('evt_')).toBe(true)
    expect(token1).not.toBe(token2)
  })

  it('hashes deterministically using HMAC-SHA256', () => {
    const token = generateEmailVerificationToken()
    const hash1 = hashEmailVerificationToken(token)
    const hash2 = hashEmailVerificationToken(token)

    expect(hash1).toBe(hash2)
    expect(hash1).toHaveLength(64)
  })
})
