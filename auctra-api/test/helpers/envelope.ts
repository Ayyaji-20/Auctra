import { expect } from 'vitest'

export type TestResponse = {
  statusCode: number
  headers: Record<string, unknown>
  json: () => unknown
}

type SuccessBody = {
  success: true
  data: unknown
  meta: { requestId: string }
}

type ErrorBody = {
  success: false
  error: {
    code: string
    message: string
    retryable: boolean
    details: unknown[]
  }
  meta: { requestId: string }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function expectRequestId(response: TestResponse) {
  const header = response.headers['x-request-id']
  expect(typeof header).toBe('string')
  expect(header).toMatch(UUID_PATTERN)
  return header as string
}

export function expectSuccessEnvelope(
  response: TestResponse,
  statusCode: number
): SuccessBody {
  const body = response.json() as SuccessBody
  const requestId = expectRequestId(response)

  expect(response.statusCode).toBe(statusCode)
  expect(body.success).toBe(true)
  expect(body.meta.requestId).toBe(requestId)
  expect(body).not.toHaveProperty('error')
  return body
}

export function expectErrorEnvelope(
  response: TestResponse,
  statusCode: number,
  code: string
): ErrorBody {
  const body = response.json() as ErrorBody
  const requestId = expectRequestId(response)

  expect(response.statusCode).toBe(statusCode)
  expect(body.success).toBe(false)
  expect(body.error.code).toBe(code)
  expect(typeof body.error.message).toBe('string')
  expect(typeof body.error.retryable).toBe('boolean')
  expect(Array.isArray(body.error.details)).toBe(true)
  expect(body.meta.requestId).toBe(requestId)
  expect(body.error.retryable).toBe(statusCode >= 500 || statusCode === 429)
  return body
}
