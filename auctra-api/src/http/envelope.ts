import type { FastifyReply } from 'fastify'

export type ErrorDetail = {
  path?: string
  message?: string
}

function requestIdFrom(reply: FastifyReply): string {
  return reply.request.id
}

function isRetryableStatus(statusCode: number): boolean {
  return statusCode >= 500 || statusCode === 429
}

export function sendSuccess<T>(
  reply: FastifyReply,
  data?: T,
  statusCode = 200,
  options?: { nextCursor?: string | null; limit?: number }
) {
  const requestId = requestIdFrom(reply)
  reply.header('x-request-id', requestId)
  const meta: {
    requestId: string
    nextCursor?: string | null
    limit?: number
  } = { requestId }
  if (options && 'nextCursor' in options) {
    meta.nextCursor = options.nextCursor ?? null
  }
  if (options && options.limit !== undefined) {
    meta.limit = options.limit
  }
  return reply.code(statusCode).send({
    success: true,
    data,
    meta
  })
}

export function sendError(
  reply: FastifyReply,
  statusCode: number,
  message: string,
  code: string,
  options?: { retryable?: boolean; details?: ErrorDetail[] }
) {
  const requestId = requestIdFrom(reply)
  reply.header('x-request-id', requestId)
  return reply.code(statusCode).send({
    success: false,
    error: {
      code,
      message,
      retryable: options?.retryable ?? isRetryableStatus(statusCode),
      details: options?.details ?? []
    },
    meta: { requestId }
  })
}
