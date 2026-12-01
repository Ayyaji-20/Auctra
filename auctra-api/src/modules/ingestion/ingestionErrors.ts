import type { EnvelopeFailure } from './contracts/v1/errors'
import { BadRequestError, PayloadTooLargeError } from '../../http/errors'

export function throwEnvelopeFailure(failure: EnvelopeFailure): never {
  if (failure.code === 'PAYLOAD_TOO_LARGE') {
    throw new PayloadTooLargeError(
      'Request body exceeds the allowed size',
      failure.code
    )
  }
  throw new BadRequestError('Invalid ingestion request', failure.code)
}
