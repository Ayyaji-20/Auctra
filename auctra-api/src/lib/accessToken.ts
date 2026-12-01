import { createHmac, timingSafeEqual } from 'node:crypto'

const TOKEN_PREFIX = 'at_'

export type AccessTokenPayload = {
  sub: string
  sid: string
  exp: number
  iat: number
}

function signBody(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url')
}

export function issueAccessToken(
  payload: Omit<AccessTokenPayload, 'iat' | 'exp'> & { ttlSeconds: number },
  secret: string
): string {
  const now = Math.floor(Date.now() / 1000)
  const full: AccessTokenPayload = {
    sub: payload.sub,
    sid: payload.sid,
    iat: now,
    exp: now + payload.ttlSeconds
  }
  const body = Buffer.from(JSON.stringify(full)).toString('base64url')
  return `${TOKEN_PREFIX}${body}.${signBody(body, secret)}`
}

export function verifyAccessToken(
  token: string,
  secret: string
): AccessTokenPayload | null {
  if (!token.startsWith(TOKEN_PREFIX)) {
    return null
  }
  const rest = token.slice(TOKEN_PREFIX.length)
  const dot = rest.lastIndexOf('.')
  if (dot <= 0) {
    return null
  }
  const body = rest.slice(0, dot)
  const signature = rest.slice(dot + 1)
  const expected = signBody(body, secret)
  const sigBuf = Buffer.from(signature)
  const expBuf = Buffer.from(expected)
  if (sigBuf.length !== expBuf.length) {
    return null
  }
  if (!timingSafeEqual(sigBuf, expBuf)) {
    return null
  }

  let payload: AccessTokenPayload
  try {
    payload = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as AccessTokenPayload
  } catch {
    return null
  }

  if (
    typeof payload.sub !== 'string' ||
    typeof payload.sid !== 'string' ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  ) {
    return null
  }

  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    return null
  }

  return payload
}

export function parseHumanBearerToken(
  authorization: string | undefined
): string | null {
  if (!authorization) {
    return null
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim())
  if (!match) {
    return null
  }
  const token = match[1]
  if (!token.startsWith(TOKEN_PREFIX)) {
    return null
  }
  return token
}

export function humanBearerHeader(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` }
}
