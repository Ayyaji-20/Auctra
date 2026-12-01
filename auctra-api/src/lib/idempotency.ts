import { BadRequestError } from '../http/errors'

export const INGESTION_RUN_START_ENDPOINT = 'ingestion:run-start' as const
export const INGESTION_BATCH_SUBMIT_ENDPOINT = 'ingestion:batch-submit' as const
export const INGESTION_RUN_COMPLETE_ENDPOINT = 'ingestion:run-complete' as const
export const INGESTION_RUN_FAIL_ENDPOINT = 'ingestion:run-fail' as const

export const IDEMPOTENCY_RETENTION_DAYS = 30
export const IDEMPOTENCY_LOCK_MS = 30_000

const IDEMPOTENCY_KEY_MAX_LENGTH = 255

export function parseIdempotencyKey(
  headerValue: string | string[] | undefined
): string | null {
  if (headerValue === undefined) {
    return null
  }
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue
  const trimmed = raw?.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    return null
  }
  return trimmed
}

export function requireIdempotencyKey(
  headerValue: string | string[] | undefined
): string {
  const key = parseIdempotencyKey(headerValue)
  if (!key) {
    throw new BadRequestError(
      'Idempotency-Key header is required',
      'MISSING_IDEMPOTENCY_KEY'
    )
  }
  return key
}
