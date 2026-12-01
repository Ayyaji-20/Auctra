import { describe, expect, it, beforeEach } from 'vitest'
import {
  clearPrincipalCache,
  getCachedPrincipal,
  getPrincipalCacheSize,
  invalidatePrincipalCache,
  setCachedPrincipal
} from '../../../src/modules/auth/principalCache'
import type { Principal } from '../../../src/lib/principal'

describe('principalCache', () => {
  beforeEach(() => {
    clearPrincipalCache()
  })

  const dummyPrincipal: Principal = {
    identityId: 'user-1',
    identityType: 'HUMAN',
    status: 'ACTIVE',
    isSuperAdmin: false,
    permissions: ['candidate:review']
  }

  it('stores and retrieves principal within TTL', () => {
    setCachedPrincipal('user-1', dummyPrincipal, 5000)
    const result = getCachedPrincipal('user-1')
    expect(result).toEqual(dummyPrincipal)
    expect(getPrincipalCacheSize()).toBe(1)
  })

  it('returns null and purges expired entries', () => {
    setCachedPrincipal('user-1', dummyPrincipal, -100) // already expired
    const result = getCachedPrincipal('user-1')
    expect(result).toBeNull()
    expect(getPrincipalCacheSize()).toBe(0)
  })

  it('invalidates a specific identity', () => {
    setCachedPrincipal('user-1', dummyPrincipal, 5000)
    setCachedPrincipal(
      'user-2',
      { ...dummyPrincipal, identityId: 'user-2' },
      5000
    )
    expect(getPrincipalCacheSize()).toBe(2)

    invalidatePrincipalCache('user-1')
    expect(getCachedPrincipal('user-1')).toBeNull()
    expect(getCachedPrincipal('user-2')).not.toBeNull()
  })

  it('invalidates all entries when identityId is omitted', () => {
    setCachedPrincipal('user-1', dummyPrincipal, 5000)
    setCachedPrincipal(
      'user-2',
      { ...dummyPrincipal, identityId: 'user-2' },
      5000
    )
    expect(getPrincipalCacheSize()).toBe(2)

    invalidatePrincipalCache()
    expect(getPrincipalCacheSize()).toBe(0)
    expect(getCachedPrincipal('user-1')).toBeNull()
    expect(getCachedPrincipal('user-2')).toBeNull()
  })
})
