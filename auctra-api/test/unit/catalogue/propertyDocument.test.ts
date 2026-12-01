import { describe, expect, it } from 'vitest'
import { resolvePersistedIsPrimary } from '../../../src/modules/catalogue/propertyDocument.service'

describe('resolvePersistedIsPrimary', () => {
  it('keeps the stored primary flag when ingest omits isPrimary', () => {
    expect(resolvePersistedIsPrimary(undefined, true)).toBe(true)
    expect(resolvePersistedIsPrimary(undefined, false)).toBe(false)
  })

  it('writes an explicit incoming value including null', () => {
    expect(resolvePersistedIsPrimary(true, false)).toBe(true)
    expect(resolvePersistedIsPrimary(false, true)).toBe(false)
    expect(resolvePersistedIsPrimary(null, true)).toBeNull()
  })

  it('stores null for a new document with no incoming flag', () => {
    expect(resolvePersistedIsPrimary(undefined, undefined)).toBeNull()
  })
})
