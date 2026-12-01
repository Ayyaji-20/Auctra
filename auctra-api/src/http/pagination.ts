import { BadRequestError } from './errors'

export type CursorPayload = {
  sortValue: string
  id: string
}

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return DEFAULT_LIMIT
  }
  if (!Number.isInteger(limit) || limit < 0) {
    throw new BadRequestError(
      'Limit must be a non-negative integer',
      'INVALID_LIMIT'
    )
  }
  return Math.min(limit, MAX_LIMIT)
}

/**
 * Callers fetch `limit + 1` rows; the extra row only signals that a next page exists.
 */
export function pageFromRows<T>(
  rows: T[],
  limit: number,
  cursorOf: (row: T) => CursorPayload
): { page: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page.at(-1)
  return {
    page,
    nextCursor: hasMore && last ? encodeCursor(cursorOf(last)) : null
  }
}

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

export function decodeCursor(cursor: string): CursorPayload {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8')
    ) as { sortValue?: unknown; id?: unknown }
    if (typeof parsed.sortValue !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('invalid cursor shape')
    }
    return { sortValue: parsed.sortValue, id: parsed.id }
  } catch {
    throw new BadRequestError('Invalid cursor', 'INVALID_CURSOR')
  }
}

export function cursorWhereDesc(
  sortField:
    | 'startedAt'
    | 'createdAt'
    | 'observedAt'
    | 'openedAt'
    | 'updatedAt'
    | 'lastSeenAt'
    | 'awaitingPublishAt',
  cursor: CursorPayload
) {
  const sortDate = new Date(cursor.sortValue)
  if (Number.isNaN(sortDate.getTime())) {
    throw new BadRequestError('Invalid cursor', 'INVALID_CURSOR')
  }
  return {
    OR: [
      { [sortField]: { lt: sortDate } },
      { [sortField]: sortDate, id: { lt: cursor.id } }
    ]
  }
}

export function cursorWhereSequenceDesc(cursor: CursorPayload) {
  const sequence = Number.parseInt(cursor.sortValue, 10)
  if (!Number.isInteger(sequence)) {
    throw new BadRequestError('Invalid cursor', 'INVALID_CURSOR')
  }
  return {
    OR: [{ sequence: { lt: sequence } }, { sequence, id: { lt: cursor.id } }]
  }
}
