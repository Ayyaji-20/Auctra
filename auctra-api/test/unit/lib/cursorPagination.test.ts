import { describe, expect, it } from 'vitest'
import {
  clampLimit,
  decodeCursor,
  encodeCursor,
  pageFromRows
} from '../../../src/http/pagination'

describe('cursorPagination', () => {
  it('round-trips cursor payloads', () => {
    const payload = {
      sortValue: '2026-08-15T08:30:00.000Z',
      id: '00000000-0000-4000-8000-000000000001'
    }
    expect(decodeCursor(encodeCursor(payload))).toEqual(payload)
  })

  it('clamps limits to the configured maximum', () => {
    expect(clampLimit(undefined)).toBe(20)
    expect(clampLimit(5)).toBe(5)
    expect(clampLimit(100)).toBe(100)
    expect(clampLimit(500)).toBe(100)
  })

  it('rejects invalid cursors', () => {
    expect(() => decodeCursor('not-a-cursor')).toThrow('Invalid cursor')
  })

  describe('pageFromRows', () => {
    const cursorOf = (row: { id: string }) => ({
      sortValue: row.id,
      id: row.id
    })

    it('trims the probe row and returns a cursor for the last kept row', () => {
      const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
      const result = pageFromRows(rows, 2, cursorOf)
      expect(result.page).toEqual([{ id: 'a' }, { id: 'b' }])
      expect(decodeCursor(result.nextCursor!)).toEqual({
        sortValue: 'b',
        id: 'b'
      })
    })

    it('returns no cursor on the last page', () => {
      const result = pageFromRows([{ id: 'a' }], 2, cursorOf)
      expect(result.page).toEqual([{ id: 'a' }])
      expect(result.nextCursor).toBeNull()
    })

    it('returns an empty page and no cursor for limit 0', () => {
      const result = pageFromRows([{ id: 'a' }], 0, cursorOf)
      expect(result.page).toEqual([])
      expect(result.nextCursor).toBeNull()
    })
  })
})
