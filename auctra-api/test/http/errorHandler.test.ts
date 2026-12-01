import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope } from '../helpers/envelope'

describe('common error handler', () => {
  let app!: Awaited<ReturnType<typeof buildTestApp>>

  beforeAll(async () => {
    app = await buildTestApp({ errorProbes: true })
  })

  afterAll(async () => {
    await app.close()
  })

  it('returns the AppError JSON body', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test__/app-error'
    })
    const body = expectErrorEnvelope(response, 404, 'USER_NOT_FOUND')
    expect(body.error.message).toBe('User not found')
    expect(body.error.details).toEqual([])
  })

  it('keeps an AppError status even when its message mentions prisma', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test__/app-error-mentions-prisma'
    })
    expectErrorEnvelope(response, 409, 'EMAIL_TAKEN')
  })

  it('returns VALIDATION_ERROR for a bad body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test__/validate',
      headers: { 'content-type': 'application/json' },
      payload: {}
    })
    const body = expectErrorEnvelope(response, 400, 'VALIDATION_ERROR')
    expect(body.error.details.length).toBeGreaterThan(0)
  })

  it('maps unauthorized, forbidden, rate limit and payload errors', async () => {
    const unauthorized = expectErrorEnvelope(
      await app.inject({ method: 'GET', url: '/__test__/unauthorized' }),
      401,
      'AUTHENTICATION_REQUIRED'
    )
    expect(unauthorized.error.retryable).toBe(false)

    const forbidden = expectErrorEnvelope(
      await app.inject({ method: 'GET', url: '/__test__/forbidden' }),
      403,
      'FORBIDDEN'
    )
    expect(forbidden.error.retryable).toBe(false)

    const rateLimited = expectErrorEnvelope(
      await app.inject({ method: 'GET', url: '/__test__/rate-limit' }),
      429,
      'RATE_LIMITED'
    )
    expect(rateLimited.error.retryable).toBe(true)

    expectErrorEnvelope(
      await app.inject({ method: 'GET', url: '/__test__/too-large' }),
      413,
      'PAYLOAD_TOO_LARGE'
    )
  })

  it('returns NOT_FOUND for an unknown route', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/no-such-route'
    })
    expectErrorEnvelope(response, 404, 'NOT_FOUND')
  })

  it('does not leak unexpected error details', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test__/boom'
    })
    const body = expectErrorEnvelope(response, 500, 'INTERNAL_SERVER_ERROR')
    const serialized = JSON.stringify(body)

    expect(body.error.message).toBe('Something went wrong')
    expect(body.error.details).toEqual([])
    expect(serialized).not.toContain('secret boom')
    expect(body).not.toHaveProperty('stack')
    expect(serialized).not.toMatch(/\/src\//)
  })

  it('hides Prisma errors behind INTERNAL_SERVER_ERROR', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test__/prisma'
    })
    const body = expectErrorEnvelope(response, 500, 'INTERNAL_SERVER_ERROR')
    const serialized = JSON.stringify(body)

    expect(body.error.message).toBe('Something went wrong')
    expect(serialized).not.toContain('prisma.user.create')
    expect(serialized).not.toContain('user.service.ts')
  })
})
