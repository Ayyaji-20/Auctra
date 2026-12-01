import type { ZodError } from 'zod'
import { V1_LIMITS, V1_CONTRACT_VERSION } from './limits'
import {
  ENVELOPE_ERROR_CODES,
  type EnvelopeFailure,
  type EnvelopeResult,
  type ValidationDetail
} from './errors'
import { hasContractVersion } from './common'

export function zodIssuesToDetails(error: ZodError): ValidationDetail[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join('.') : undefined
    return { path, message: issue.message }
  })
}

export function envelopeFailure(
  code: EnvelopeFailure['code'],
  details: ValidationDetail[] = []
): EnvelopeFailure {
  return { ok: false, code, details }
}

export function checkContractVersion(value: unknown): EnvelopeFailure | null {
  if (!hasContractVersion(value)) {
    return envelopeFailure(ENVELOPE_ERROR_CODES.MALFORMED_ENVELOPE, [
      { path: 'contractVersion', message: 'Required field is missing' }
    ])
  }
  if (value.contractVersion !== V1_CONTRACT_VERSION) {
    return envelopeFailure(ENVELOPE_ERROR_CODES.UNSUPPORTED_CONTRACT_VERSION, [
      {
        path: 'contractVersion',
        message: `Unsupported contract version: ${String(value.contractVersion)}`
      }
    ])
  }
  return null
}

export function parseEnvelope<T>(
  value: unknown,
  schema: {
    safeParse: (
      input: unknown
    ) => { success: true; data: T } | { success: false; error: ZodError }
  }
): EnvelopeResult<T> {
  const versionError = checkContractVersion(value)
  if (versionError) {
    return versionError
  }

  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    return envelopeFailure(
      ENVELOPE_ERROR_CODES.MALFORMED_ENVELOPE,
      zodIssuesToDetails(parsed.error)
    )
  }

  return { ok: true, data: parsed.data }
}

export function assertBodyWithinLimit(
  bodyBytes: number
): EnvelopeFailure | null {
  if (bodyBytes > V1_LIMITS.maxBodyBytes) {
    return envelopeFailure(ENVELOPE_ERROR_CODES.PAYLOAD_TOO_LARGE, [
      {
        path: 'body',
        message: `Request body exceeds ${V1_LIMITS.maxBodyBytes} bytes`
      }
    ])
  }
  return null
}
