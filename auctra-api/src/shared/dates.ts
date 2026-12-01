import { BadRequestError } from '../http/errors'

const DAY_MS = 24 * 60 * 60 * 1000

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS)
}

export function formatIsoUtcTimestamp(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function parseIsoDate(value: string, field: string): Date {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestError(`Invalid ${field}`, 'INVALID_TIMESTAMP')
  }
  return date
}
