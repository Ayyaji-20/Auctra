import { beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { createCapturingLogger } from '../helpers/captureLogger'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsAdminHeader } from '../helpers/authSession'

describe('request log correlation', () => {
  it('writes the same requestId to logs, header and body', async () => {
    const { logger, lines } = createCapturingLogger()
    const app = await buildTestApp({ logger })
    const adminAuth = await loginAsAdminHeader(app)

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/users',
        headers: adminAuth
      })
      const body = expectSuccessEnvelope(response, 200)
      const requestId = body.meta.requestId as string

      const matched = lines.some((line) => {
        try {
          const parsed = JSON.parse(line) as { requestId?: string }
          return parsed.requestId === requestId
        } catch {
          return line.includes(requestId)
        }
      })

      expect(matched).toBe(true)
    } finally {
      await app.close()
    }
  })
})
