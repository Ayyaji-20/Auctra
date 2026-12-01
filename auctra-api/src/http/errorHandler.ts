import fp from 'fastify-plugin'
import type { FastifyError } from 'fastify'
import { AppError } from './errors'
import { sendError, type ErrorDetail } from './envelope'

function isPrismaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const name = (error as { name?: string }).name ?? ''
  const message = (error as { message?: string }).message ?? ''
  return name.startsWith('PrismaClient') || /prisma/i.test(message)
}

function looksInternal(message: string): boolean {
  return /prisma|\/src\/|\.ts:\d+|at\s+\S+\s+\(/i.test(message)
}

function validationDetails(error: FastifyError): ErrorDetail[] {
  if (!error.validation) {
    return []
  }
  return error.validation.map((item) => {
    const missing =
      item.params && typeof item.params.missingProperty === 'string'
        ? item.params.missingProperty
        : undefined
    const path = item.instancePath
      ? item.instancePath.replace(/^\//, '').replace(/\//g, '.')
      : missing
    return {
      path,
      message: item.message
    }
  })
}

export default fp(async (fastify) => {
  fastify.setNotFoundHandler((_request, reply) => {
    return sendError(reply, 404, 'Not found', 'NOT_FOUND')
  })

  fastify.setErrorHandler<FastifyError | AppError>((error, request, reply) => {
    if (error instanceof AppError) {
      return sendError(reply, error.statusCode, error.message, error.code, {
        retryable: error.retryable,
        details: error.details
      })
    }

    if (isPrismaError(error)) {
      request.log.error({ err: error, requestId: request.id }, 'database error')
      return sendError(
        reply,
        500,
        'Something went wrong',
        'INTERNAL_SERVER_ERROR'
      )
    }

    if (error.validation) {
      return sendError(reply, 400, 'Invalid request body', 'VALIDATION_ERROR', {
        details: validationDetails(error)
      })
    }

    if (error.statusCode === 413) {
      return sendError(reply, 413, 'Payload too large', 'PAYLOAD_TOO_LARGE')
    }

    if (error.statusCode && error.statusCode < 500) {
      const message =
        error.message && !looksInternal(error.message)
          ? error.message
          : 'Bad request'
      return sendError(
        reply,
        error.statusCode,
        message,
        error.code ?? 'REQUEST_ERROR'
      )
    }

    request.log.error({ err: error, requestId: request.id }, 'unhandled error')
    return sendError(
      reply,
      500,
      'Something went wrong',
      'INTERNAL_SERVER_ERROR'
    )
  })
})
