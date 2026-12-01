import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function headerValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw) {
    return undefined
  }
  const trimmed = raw.trim()
  if (trimmed.length !== 36 || !UUID_PATTERN.test(trimmed)) {
    return undefined
  }
  return trimmed
}

// Use a client UUID when it is safe; otherwise mint one.
export function generateRequestId(req: IncomingMessage): string {
  return headerValue(req.headers['x-request-id']) ?? randomUUID()
}
