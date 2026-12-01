import { describe, expect, it } from 'vitest'
import {
  deepMerge,
  isPlainObject,
  valuesEqual
} from '../../../src/shared/objects'

describe('objectUtils', () => {
  it('identifies plain objects', () => {
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject([])).toBe(false)
    expect(isPlainObject(null)).toBe(false)
  })

  it('deep merges nested objects', () => {
    expect(
      deepMerge(
        { property: { title: 'A', address: { city: 'Bengaluru' } } },
        { property: { address: { postalCode: '560001' } } }
      )
    ).toEqual({
      property: {
        title: 'A',
        address: { city: 'Bengaluru', postalCode: '560001' }
      }
    })
  })

  it('compares values with JSON semantics', () => {
    expect(valuesEqual(null, undefined)).toBe(true)
    expect(valuesEqual({ a: 1 }, { a: 1 })).toBe(true)
    expect(valuesEqual({ a: 1 }, { a: 2 })).toBe(false)
  })
})
