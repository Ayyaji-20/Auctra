import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'

export function generateOtpCode(length = 6): string {
  const max = 10 ** length
  const num = randomInt(0, max)
  return String(num).padStart(length, '0')
}

export function computeOtpDigest(
  requestId: string,
  channel: string,
  destination: string,
  code: string,
  secret: string
): string {
  const payload = `${requestId}:${channel}:${destination}:${code}`
  return createHmac('sha256', secret).update(payload).digest('hex')
}

export function verifyOtpDigest(
  requestId: string,
  channel: string,
  destination: string,
  submittedcode: string,
  storedDigest: string,
  secret: string
): boolean {
  const computed = computeOtpDigest(
    requestId,
    channel,
    destination,
    submittedcode,
    secret
  )
  const a = Buffer.from(computed, 'utf-8')
  const b = Buffer.from(storedDigest, 'utf-8')
  if (a.length != b.length) {
    return false
  }
  return timingSafeEqual(a, b)
}
