export const ENVELOPE_ERROR_CODES = {
  UNSUPPORTED_CONTRACT_VERSION: 'UNSUPPORTED_CONTRACT_VERSION',
  MALFORMED_ENVELOPE: 'MALFORMED_ENVELOPE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  DUPLICATE_RECORD_KEY: 'DUPLICATE_RECORD_KEY'
} as const

export const RECORD_ERROR_CODES = {
  MISSING_REQUIRED_FIELD: 'MISSING_REQUIRED_FIELD',
  INVALID_FIELD_TYPE: 'INVALID_FIELD_TYPE',
  INVALID_ENUM_VALUE: 'INVALID_ENUM_VALUE',
  INVALID_MONEY_FORMAT: 'INVALID_MONEY_FORMAT',
  INVALID_TIMESTAMP: 'INVALID_TIMESTAMP',
  INVALID_URL: 'INVALID_URL',
  INVALID_HASH_FORMAT: 'INVALID_HASH_FORMAT',
  ASSET_UPLOAD_NOT_COMPLETED: 'ASSET_UPLOAD_NOT_COMPLETED'
} as const

export type EnvelopeErrorCode =
  (typeof ENVELOPE_ERROR_CODES)[keyof typeof ENVELOPE_ERROR_CODES]

export type RecordErrorCode =
  (typeof RECORD_ERROR_CODES)[keyof typeof RECORD_ERROR_CODES]

export type ValidationDetail = {
  path?: string
  message?: string
}

export type EnvelopeFailure = {
  ok: false
  code: EnvelopeErrorCode
  details: ValidationDetail[]
}

export type EnvelopeSuccess<T> = {
  ok: true
  data: T
}

export type EnvelopeResult<T> = EnvelopeSuccess<T> | EnvelopeFailure

export type RecordValidationError = {
  code: RecordErrorCode
  path: string
  message: string
}

export type RecordValidationResult =
  | { status: 'VALID'; errors: [] }
  | { status: 'INVALID'; errors: RecordValidationError[] }
