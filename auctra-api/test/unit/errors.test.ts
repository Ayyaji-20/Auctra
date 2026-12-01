import { describe, expect, it } from 'vitest'
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ServiceUnavailableError,
  UnauthorizedError
} from '../../src/http/errors'

describe('AppError subclasses', () => {
  it('maps BadRequestError to 400', () => {
    const error = new BadRequestError(
      'Invalid request body',
      'INVALID_REQUEST_BODY'
    )
    expect(error.statusCode).toBe(400)
    expect(error.code).toBe('INVALID_REQUEST_BODY')
    expect(error.retryable).toBe(false)
  })

  it('maps NotFoundError to 404', () => {
    const error = new NotFoundError('User not found', 'USER_NOT_FOUND')
    expect(error.statusCode).toBe(404)
  })

  it('maps ConflictError to 409', () => {
    const error = new ConflictError('Email already registered', 'EMAIL_EXISTS')
    expect(error.statusCode).toBe(409)
  })

  it('maps auth and rate-limit errors', () => {
    expect(new UnauthorizedError().statusCode).toBe(401)
    expect(new UnauthorizedError().code).toBe('AUTHENTICATION_REQUIRED')
    expect(new ForbiddenError().statusCode).toBe(403)
    expect(new ForbiddenError().code).toBe('FORBIDDEN')
    expect(new RateLimitError().statusCode).toBe(429)
    expect(new RateLimitError().retryable).toBe(true)
    expect(new ServiceUnavailableError().statusCode).toBe(503)
    expect(new ServiceUnavailableError().retryable).toBe(true)
    expect(
      new ServiceUnavailableError(
        'Search is temporarily unavailable',
        'SEARCH_UNAVAILABLE'
      ).code
    ).toBe('SEARCH_UNAVAILABLE')
  })
})
