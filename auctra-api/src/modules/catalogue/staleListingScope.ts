import type { Prisma } from '@prisma/client'

export type InventoryRunScope = {
  city?: string
  bank?: string
}

export function parseInventoryRunScope(scope: unknown): InventoryRunScope {
  if (typeof scope !== 'object' || scope === null) {
    return {}
  }
  const value = scope as Record<string, unknown>
  return {
    city: typeof value.city === 'string' ? value.city : undefined,
    bank: typeof value.bank === 'string' ? value.bank : undefined
  }
}

export function hasBoundedStaleScope(scope: unknown): boolean {
  const parsed = parseInventoryRunScope(scope)
  return Boolean(parsed.city || parsed.bank)
}

export function listingMatchesInventoryScope(
  listing: {
    property: { city: string }
    auctions: Array<{ bankName: string | null }>
  },
  scope: InventoryRunScope
): boolean {
  if (scope.city) {
    if (listing.property.city.toLowerCase() !== scope.city.toLowerCase()) {
      return false
    }
  }

  if (scope.bank) {
    const bankMatches = listing.auctions.some(
      (auction) => auction.bankName?.toLowerCase() === scope.bank!.toLowerCase()
    )
    if (!bankMatches) {
      return false
    }
  }

  return true
}

export function buildActiveListingsInInventoryScopeWhere(
  sourceId: string,
  scope: InventoryRunScope
): Prisma.SourceListingWhereInput {
  const where: Prisma.SourceListingWhereInput = {
    sourceId,
    status: 'ACTIVE'
  }

  if (scope.city) {
    where.property = {
      city: { equals: scope.city, mode: 'insensitive' }
    }
  }

  if (scope.bank) {
    where.auctions = {
      some: {
        bankName: { equals: scope.bank, mode: 'insensitive' }
      }
    }
  }

  return where
}
