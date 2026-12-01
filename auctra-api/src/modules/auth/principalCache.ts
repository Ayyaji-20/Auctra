import type { Principal } from '../../lib/principal'

type CacheEntry = {
  principal: Principal
  expiresAt: number
}

// Bounded in-process cache with 10-second TTL
const DEFAULT_TTL_MS = 10_000
const MAX_CACHE_ENTRIES = 1_000

const cache = new Map<string, CacheEntry>()

export function getCachedPrincipal(identityId: string): Principal | null {
  const entry = cache.get(identityId)
  if (!entry) {
    return null
  }
  if (Date.now() > entry.expiresAt) {
    cache.delete(identityId)
    return null
  }
  return entry.principal
}

export function setCachedPrincipal(
  identityId: string,
  principal: Principal,
  ttlMs: number = DEFAULT_TTL_MS
): void {
  // Evict oldest entries if map exceeds maximum capacity
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = cache.keys().next().value
    if (firstKey) {
      cache.delete(firstKey)
    }
  }
  cache.set(identityId, {
    principal,
    expiresAt: Date.now() + ttlMs
  })
}

/** Invalidate cache for a specific user, or clear all when identityId is omitted. */
export function invalidatePrincipalCache(identityId?: string): void {
  if (identityId) {
    cache.delete(identityId)
  } else {
    cache.clear()
  }
}

export function clearPrincipalCache(): void {
  cache.clear()
}

export function getPrincipalCacheSize(): number {
  return cache.size
}
