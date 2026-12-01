import type { ErrorDetail } from './envelope'

export class AppError extends Error {
  statusCode: number
  code: string
  retryable: boolean
  details?: ErrorDetail[]

  constructor(
    statusCode: number,
    code: string,
    message: string,
    retryable?: boolean,
    details?: ErrorDetail[]
  ) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
    this.code = code
    this.retryable = retryable ?? (statusCode >= 500 || statusCode === 429)
    this.details = details
  }
}

export class BadRequestError extends AppError {
  constructor(
    message = 'Bad request',
    code = 'BAD_REQUEST',
    details?: ErrorDetail[]
  ) {
    super(400, code, message, false, details)
  }
}

/** Stable 401 code for missing/invalid credentials (human or scraper). */
export const AUTHENTICATION_REQUIRED = 'AUTHENTICATION_REQUIRED'

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized', code = AUTHENTICATION_REQUIRED) {
    super(401, code, message, false)
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden', code = 'FORBIDDEN') {
    super(403, code, message, false)
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Not found', code = 'NOT_FOUND') {
    super(404, code, message, false)
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflict', code = 'CONFLICT', retryable = false) {
    super(409, code, message, retryable)
  }
}

export function identicalRequestInProgressError(): ConflictError {
  return new ConflictError(
    'An identical request is already in progress',
    'IDEMPOTENCY_REQUEST_IN_PROGRESS',
    true
  )
}

export class UnprocessableEntityError extends AppError {
  constructor(
    message = 'Unprocessable entity',
    code = 'UNPROCESSABLE_ENTITY',
    details?: ErrorDetail[]
  ) {
    super(422, code, message, false, details)
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = 'Payload too large', code = 'PAYLOAD_TOO_LARGE') {
    super(413, code, message, false)
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests', code = 'RATE_LIMITED') {
    super(429, code, message, true)
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message = 'Service temporarily unavailable',
    code = 'SERVICE_UNAVAILABLE'
  ) {
    super(503, code, message, true)
  }
}

export class SearchUnavailableError extends AppError {
  constructor(
    message = 'Search is temporarily unavailable',
    code = 'SEARCH_UNAVAILABLE'
  ) {
    super(503, code, message, true)
  }
}
