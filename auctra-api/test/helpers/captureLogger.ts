import { Writable } from 'node:stream'
import pino from 'pino'

export function createCapturingLogger() {
  const lines: string[] = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk))
      callback()
    }
  })
  const logger = pino(
    {
      level: 'info',
      redact: {
        paths: ['req.headers.authorization', 'req.headers.Authorization'],
        censor: '[REDACTED]'
      }
    },
    stream
  )
  return { logger, lines }
}
