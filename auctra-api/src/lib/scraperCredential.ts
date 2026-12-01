import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual
} from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const SCRYPT_KEYLEN = 64

let dummyHashPromise: Promise<string> | undefined

export function generateScraperCredential(): { keyId: string; secret: string } {
  return {
    keyId: `ak_${randomBytes(18).toString('base64url')}`,
    secret: randomBytes(32).toString('base64url')
  }
}

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16)
  const derived = (await scrypt(secret, salt, SCRYPT_KEYLEN)) as Buffer
  return `scrypt:${salt.toString('base64url')}:${derived.toString('base64url')}`
}

export function parseBearerCredential(
  authorization: string | undefined
): { keyId: string; secret: string } | null {
  if (!authorization) {
    return null
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim())
  if (!match) {
    return null
  }
  const token = match[1]
  const dot = token.indexOf('.')
  if (dot <= 0) {
    return null
  }
  const keyId = token.slice(0, dot)
  const secret = token.slice(dot + 1)
  if (!keyId.startsWith('ak_') || !secret) {
    return null
  }
  return { keyId, secret }
}

export function scraperBearerToken(keyId: string, secret: string): string {
  return `Bearer ${keyId}.${secret}`
}

async function dummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashSecret('__auctra_unknown_key_timing__')
  }
  return dummyHashPromise
}

export async function verifySecret(
  secret: string,
  storedHash: string
): Promise<boolean> {
  if (!storedHash.startsWith('scrypt:')) {
    return false
  }
  const parts = storedHash.split(':')
  if (parts.length !== 3) {
    return false
  }
  const salt = Buffer.from(parts[1], 'base64url')
  const expected = Buffer.from(parts[2], 'base64url')
  if (expected.length !== SCRYPT_KEYLEN) {
    return false
  }
  const derived = (await scrypt(secret, salt, SCRYPT_KEYLEN)) as Buffer
  if (derived.length !== expected.length) {
    return false
  }
  return timingSafeEqual(derived, expected)
}

export async function verifySecretWithTimingProtection(
  secret: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  const hash = storedHash ?? (await dummyHash())
  return verifySecret(secret, hash)
}
