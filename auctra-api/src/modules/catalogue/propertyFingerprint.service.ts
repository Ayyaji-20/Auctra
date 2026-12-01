import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { DbClient } from '../../infra/db'
import { isPlainObject } from '../../shared/objects'
import type { PossiblePropertyMatchOut } from '../../interfaces/candidate.interface'
import { findPropertiesForMatchHint } from '../../dao/property.dao'
import {
  canonicalCity,
  canonicalState,
  cityQueryValues,
  normalizeAddressLine
} from './matching/normalize'
import { profileFromListingData, profileFromProperty } from './matching/profile'
import { compareProfiles, type MatchResult } from './matching/propertyMatch'

export type CandidatePropertyInput = {
  propertyType?: string | null
  address?: {
    line1?: string | null
    city?: string | null
    state?: string | null
    postalCode?: string | null
    country?: string | null
  } | null
}

export type PropertyHint = {
  matchType: 'FINGERPRINT_EXACT' | 'LIKELY' | 'POSSIBLE'
  score: number
  reasons: string[]
}

/** Rows scored per hint lookup, on top of the exact-key rows. */
export const HINT_POOL = 50

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** A stored or effective `property` object → the shape fingerprint and match lookups expect. */
export function candidatePropertyInputFromEffective(
  property: Record<string, unknown> | null
): CandidatePropertyInput {
  const address = isPlainObject(property?.address) ? property.address : null
  return {
    propertyType: optionalString(property?.propertyType),
    address: address
      ? {
          line1: optionalString(address.line1),
          city: optionalString(address.city),
          state: optionalString(address.state),
          postalCode: optionalString(address.postalCode),
          country: optionalString(address.country)
        }
      : null
  }
}

/** A line can identify a property when it is long enough and has a number or a real word. */
export function usableAddressLine(line: string): boolean {
  if (line.length < 8) return false
  if (/\d/.test(line)) return true
  return line.split(' ').some((word) => word.length >= 3)
}

/**
 * Address key for cross-source grouping.
 * `sha256(v2 | normalized line | canonical city | canonical state)`.
 * Returns null when the line cannot identify a property.
 */
export function computePropertyFingerprint(
  property: CandidatePropertyInput
): string | null {
  const line = normalizeAddressLine(property.address?.line1)
  if (!usableAddressLine(line)) return null
  const key = [
    'v2',
    line,
    canonicalCity(property.address?.city),
    canonicalState(property.address?.state)
  ].join('|')
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

/** Fingerprint from a scraper record or a stored `{ property, auction }` payload. */
export function computePropertyFingerprintFromListing(
  data: unknown
): string | null {
  if (!isPlainObject(data)) return null
  const property = isPlainObject(data.property) ? data.property : data
  return computePropertyFingerprint(
    candidatePropertyInputFromEffective(property)
  )
}

/** Exact key wins unless the comparison is blocked. Otherwise only likely and possible hints. */
export function classifyPropertyHint(
  fingerprint: string | null,
  otherFingerprint: string | null,
  result: MatchResult
): PropertyHint | null {
  if (result.decision === 'BLOCKED') return null
  const exact = Boolean(
    fingerprint && otherFingerprint && fingerprint === otherFingerprint
  )
  if (exact) {
    return {
      matchType: 'FINGERPRINT_EXACT',
      score: result.score,
      reasons: result.reasons
    }
  }
  if (result.decision === 'LIKELY' || result.decision === 'POSSIBLE') {
    return {
      matchType: result.decision,
      score: result.score,
      reasons: result.reasons
    }
  }
  return null
}

export function sortHints(left: PropertyHint, right: PropertyHint): number {
  const rank = { FINGERPRINT_EXACT: 0, LIKELY: 1, POSSIBLE: 2 }
  return (
    rank[left.matchType] - rank[right.matchType] || right.score - left.score
  )
}

function buildAddressSummary(property: {
  addressLine: string
  city: string
  stateCode: string
  postalCode: string | null
}): string {
  const postal = property.postalCode ? ` ${property.postalCode}` : ''
  return `${property.addressLine}, ${property.city}, ${property.stateCode}${postal}`.trim()
}

export async function findPossiblePropertyMatches(
  db: DbClient,
  property: CandidatePropertyInput,
  options: {
    excludePropertyId?: string
    limit?: number
    listing?: unknown
  } = {}
): Promise<PossiblePropertyMatchOut[]> {
  const cities = cityQueryValues(property.address?.city)
  if (cities.length === 0) return []

  const fingerprint = computePropertyFingerprint(property)
  const incoming = profileFromListingData(
    options.listing ?? {
      property: {
        propertyType: property.propertyType,
        address: property.address
      }
    }
  )
  const base: Prisma.PropertyWhereInput = {
    status: { in: ['DRAFT', 'ACTIVE'] },
    ...(options.excludePropertyId
      ? { id: { not: options.excludePropertyId } }
      : {})
  }
  const postalCode = property.address?.postalCode?.trim()
  const exactRows = fingerprint
    ? await findPropertiesForMatchHint(
        db,
        { ...base, propertyFingerprint: fingerprint },
        options.limit ?? 10
      )
    : []
  const poolRows = await findPropertiesForMatchHint(
    db,
    {
      ...base,
      AND: [
        {
          OR: cities.map((city) => ({
            city: { equals: city, mode: 'insensitive' as const }
          }))
        },
        ...(postalCode ? [{ OR: [{ postalCode }, { postalCode: null }] }] : [])
      ]
    },
    HINT_POOL
  )
  const rows = [
    ...new Map([...exactRows, ...poolRows].map((row) => [row.id, row])).values()
  ]

  const matches: PossiblePropertyMatchOut[] = []
  for (const row of rows) {
    const rowFingerprint = computePropertyFingerprint({
      propertyType: row.propertyTypeCode,
      address: {
        line1: row.addressLine,
        city: row.city,
        state: row.stateCode,
        postalCode: row.postalCode,
        country: row.countryCode
      }
    })
    const hint = classifyPropertyHint(
      fingerprint,
      rowFingerprint,
      compareProfiles(incoming, profileFromProperty(row, row.auctions[0]))
    )
    if (!hint) continue
    matches.push({
      propertyId: row.id,
      publicId: row.publicId,
      addressSummary: buildAddressSummary(row),
      ...hint,
      kind: 'PROPERTY'
    })
  }

  matches.sort(sortHints)
  return matches.slice(0, options.limit ?? 10)
}
