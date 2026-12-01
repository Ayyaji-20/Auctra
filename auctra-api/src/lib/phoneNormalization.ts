import { BadRequestError } from '../http/errors'

export function normalizePhone(raw: string): string {
  if (!raw || typeof raw != 'string') {
    throw new BadRequestError('Phone no is required', 'INVALID_DESTINATION')
  }
  // Remove common punctuation: spaces, hyphens, brackets, dots
  const cleaned = raw.replace(/[\s\-().]/g, '')

  // E.164 format: must start with '+' and have between 7 and 15 digits (ITU-T recommendation)
  const e164Regex = /^\+[1-9]\d{6,14}$/

  if (!e164Regex.test(cleaned)) {
    throw new BadRequestError(
      'Phone number must be a valid international E.164 format',
      'INVALID_DESTINATION'
    )
  }

  return cleaned
}
