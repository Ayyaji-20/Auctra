import { describe, expect, it } from 'vitest'
import { canonicalRequestHash } from '../../src/shared/canonicalHash'

describe('canonicalRequestHash', () => {
  it('produces stable hashes regardless of object key order', () => {
    const left = {
      contractVersion: '1.0',
      clientRunId: 'run-1',
      mode: 'TARGETED',
      scope: { city: 'Bengaluru', pageLimit: 10 }
    }
    const right = {
      scope: { pageLimit: 10, city: 'Bengaluru' },
      mode: 'TARGETED',
      clientRunId: 'run-1',
      contractVersion: '1.0'
    }
    expect(canonicalRequestHash(left)).toBe(canonicalRequestHash(right))
  })

  it('changes when request content changes', () => {
    const base = {
      contractVersion: '1.0',
      clientRunId: 'run-1',
      mode: 'TARGETED',
      scope: { city: 'Bengaluru' }
    }
    const changed = {
      ...base,
      scope: { city: 'Mumbai' }
    }
    expect(canonicalRequestHash(base)).not.toBe(canonicalRequestHash(changed))
  })
})
