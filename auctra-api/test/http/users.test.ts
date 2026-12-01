import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import {
  cleanupTestUsersByEmailSuffix,
  testEmail
} from '../helpers/testDatabase'
import { loginAsAdminHeader, TEST_ADMIN_PASSWORD } from '../helpers/authSession'
import {
  expectErrorEnvelope,
  expectRequestId,
  expectSuccessEnvelope
} from '../helpers/envelope'

describe('GET/POST /api/v1/users', () => {
  let app!: TestApp
  let adminAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    adminAuth = await loginAsAdminHeader(app)
  })

  afterEach(async () => {
    await cleanupTestUsersByEmailSuffix(app.prisma)
  })

  afterAll(async () => {
    await app.close()
  })

  it('lists users', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: adminAuth
    })
    const body = expectSuccessEnvelope(response, 200)
    const data = body.data as { items: unknown[] }
    expect(Array.isArray(data.items)).toBe(true)
  })

  it('creates a user', async () => {
    const email = testEmail('create')
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Test User',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const body = expectSuccessEnvelope(response, 201)
    const user = body.data as {
      id: string
      createdAt: string
      updatedAt: string
    }
    expect(body.data).toMatchObject({
      email,
      displayName: 'Test User'
    })
    expect(typeof user.id).toBe('string')
    expect(typeof user.createdAt).toBe('string')
    expect(typeof user.updatedAt).toBe('string')
  })

  it('rejects create without password', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { email: testEmail('no-password'), displayName: 'No Password' }
    })
    const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
    expect(body.error.message).toBe('Validation failed')
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'password',
          message: 'Password is required'
        })
      ])
    )
  })

  it('rejects create with a short password', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email: testEmail('short-password'),
        displayName: 'Short Password',
        password: '1'
      }
    })
    const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
    expect(body.error.message).toBe('Validation failed')
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'password',
          message: 'Use a password with at least 8 characters'
        })
      ])
    )
  })

  it('rejects an invalid create body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: { email: 'not-an-email' }
    })
    const body = expectErrorEnvelope(response, 400, 'INVALID_REQUEST_BODY')
    expect(body.error.message).toBe('Validation failed')
    expect(body.error.retryable).toBe(false)
  })

  it('rejects a duplicate email', async () => {
    const email = testEmail('conflict')
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'First',
        password: TEST_ADMIN_PASSWORD
      }
    })
    expect(first.statusCode).toBe(201)

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { 'content-type': 'application/json', ...adminAuth },
      payload: {
        email,
        displayName: 'Second',
        password: TEST_ADMIN_PASSWORD
      }
    })
    const body = expectErrorEnvelope(second, 409, 'EMAIL_EXISTS')
    expect(body.error.message).toBe('Email already registered')
  })

  it('echoes a safe incoming request id', async () => {
    const requestId = randomUUID()
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: { 'x-request-id': requestId, ...adminAuth }
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.meta.requestId).toBe(requestId)
    expect(response.headers['x-request-id']).toBe(requestId)
  })

  it('ignores an unsafe incoming request id', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/users',
      headers: {
        'x-request-id': 'not a uuid / ../src/app.ts',
        ...adminAuth
      }
    })
    const body = expectSuccessEnvelope(response, 200)
    expect(body.meta.requestId).not.toBe('not a uuid / ../src/app.ts')
    expectRequestId(response)
  })
})
