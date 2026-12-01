import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectRequestId } from '../helpers/envelope'

describe('GET /healthz', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>

  beforeAll(async () => {
    app = await buildTestApp()
  })

  afterAll(async () => {
    await app.close()
  })

  it('returns backend, postgres and elasticsearch status', async () => {
    const response = await app.inject({ method: 'GET', url: '/healthz' })
    const body = response.json()

    expect(response.statusCode).toBe(200)
    expectRequestId(response)
    expect(body).toMatchObject({
      status: 'ok',
      backend: 'up',
      postgres: 'up',
      elasticsearch: 'up'
    })
    expect(body.success).toBeUndefined()
  })

  it('keeps backend up when elasticsearch is down', async () => {
    const ping = vi.spyOn(app.elasticsearch, 'ping').mockResolvedValue(false)

    const response = await app.inject({ method: 'GET', url: '/healthz' })
    const body = response.json()

    ping.mockRestore()
    expect(response.statusCode).toBe(200)
    expect(body).toMatchObject({
      status: 'degraded',
      backend: 'up',
      postgres: 'up',
      elasticsearch: 'down'
    })
  })

  it('keeps backend up when postgres is down', async () => {
    const query = vi
      .spyOn(app.prisma.source, 'findFirst')
      .mockRejectedValue(new Error('postgres unavailable'))

    const response = await app.inject({ method: 'GET', url: '/healthz' })
    const body = response.json()

    query.mockRestore()
    expect(response.statusCode).toBe(200)
    expect(body).toMatchObject({
      status: 'degraded',
      backend: 'up',
      postgres: 'down',
      elasticsearch: 'up'
    })
  })
})
