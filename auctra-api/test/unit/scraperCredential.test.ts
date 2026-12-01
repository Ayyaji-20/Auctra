import { describe, expect, it } from 'vitest'
import {
  generateScraperCredential,
  hashSecret,
  parseBearerCredential,
  scraperBearerToken,
  verifySecret,
  verifySecretWithTimingProtection
} from '../../src/lib/scraperCredential'

describe('scraper credential crypto', () => {
  it('generates high-entropy key id and secret', () => {
    const first = generateScraperCredential()
    const second = generateScraperCredential()

    expect(first.keyId).toMatch(/^ak_/)
    expect(first.keyId).not.toBe(second.keyId)
    expect(first.secret).not.toBe(second.secret)
    expect(first.secret.length).toBeGreaterThanOrEqual(32)
  })

  it('stores a verifier, not the plaintext secret', async () => {
    const { secret } = generateScraperCredential()
    const hashed = await hashSecret(secret)

    expect(hashed.startsWith('scrypt:')).toBe(true)
    expect(hashed).not.toContain(secret)
  })

  it('verifies a stored secret hash', async () => {
    const { secret } = generateScraperCredential()
    const hashed = await hashSecret(secret)

    expect(await verifySecret(secret, hashed)).toBe(true)
    expect(await verifySecret('wrong-secret', hashed)).toBe(false)
  })

  it('runs timing protection when the key id is unknown', async () => {
    const { secret } = generateScraperCredential()
    expect(await verifySecretWithTimingProtection(secret, null)).toBe(false)
  })

  it('parses bearer credentials as keyId.secret', () => {
    const { keyId, secret } = generateScraperCredential()
    const header = scraperBearerToken(keyId, secret)
    expect(parseBearerCredential(header)).toEqual({ keyId, secret })
    expect(parseBearerCredential('Basic abc')).toBeNull()
  })
})
