import type { ZodError, ZodType } from 'zod'
import { BadRequestError } from './errors'
import type { ErrorDetail } from './envelope'

export function zodIssuesToDetails(error: ZodError): ErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : undefined,
    message: issue.message
  }))
}

/** For HTML pages that render an error themselves: returns '' instead of throwing. */
export function queryStringOrEmpty(query: unknown, key: string): string {
  if (typeof query !== 'object' || query === null) {
    return ''
  }
  const value = (query as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : ''
}

export function parseRequestBodyOrThrow<T>(
  schema: ZodType<T>,
  body: unknown,
  options?: { message?: string; code?: string }
): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new BadRequestError(
      options?.message ?? 'Validation failed',
      options?.code ?? 'INVALID_REQUEST_BODY',
      zodIssuesToDetails(parsed.error)
    )
  }
  return parsed.data
}

export function parseQueryOrThrow<T>(
  schema: ZodType<T>,
  query: unknown,
  options?: { message?: string; code?: string }
): T {
  const parsed = schema.safeParse(query)
  if (!parsed.success) {
    throw new BadRequestError(
      options?.message ?? 'Invalid query parameters',
      options?.code ?? 'INVALID_QUERY',
      zodIssuesToDetails(parsed.error)
    )
  }
  return parsed.data
}

export function parseParamsOrThrow<T>(
  schema: ZodType<T>,
  params: unknown,
  options?: { message?: string; code?: string }
): T {
  const parsed = schema.safeParse(params)
  if (!parsed.success) {
    throw new BadRequestError(
      options?.message ?? 'Invalid request parameters',
      options?.code ?? 'INVALID_REQUEST_BODY',
      zodIssuesToDetails(parsed.error)
    )
  }
  return parsed.data
}
