import type { FastifyInstance } from 'fastify'
import { NotFoundError } from '../../http/errors'
import { findCityLocation, toLocationSlug } from './locationSlug'
import type {
  LocationItemOut,
  ListLocationsOut
} from '../../interfaces/publicLocation.interface'

export type { LocationItemOut, ListLocationsOut }

type EnrichedCity = {
  id: string
  name: string
  slug: string
  aliases: string[]
  stateCode: string | null
  propertyCount: number
  isPopular: boolean
  sortOrder: number
}

/** Normalizes search text and location strings consistently */
export function normalizeLocationText(value: string): string {
  return value.trim().toLowerCase().normalize('NFKD').replace(/\s+/g, ' ')
}

export function toLocationItem(city: EnrichedCity): LocationItemOut {
  return {
    slug: city.slug,
    name: city.name,
    propertyCount: city.propertyCount
  }
}

function filterCitiesByQuery(
  cities: EnrichedCity[],
  query: string
): LocationItemOut[] {
  const normalizedQuery = normalizeLocationText(query)

  const matched = cities.filter((city) => {
    const matchName = normalizeLocationText(city.name).includes(normalizedQuery)
    const matchSlug = normalizeLocationText(city.slug).includes(normalizedQuery)
    const matchAlias = city.aliases.some((alias) =>
      normalizeLocationText(alias).includes(normalizedQuery)
    )
    return matchName || matchSlug || matchAlias
  })

  matched.sort((a, b) => a.name.localeCompare(b.name))
  return matched.map(toLocationItem)
}

/**
 * Retrieves the public locations catalogue according to the V1 specification.
 */
export async function listLocations(
  fastify: FastifyInstance,
  q?: string
): Promise<ListLocationsOut> {
  const db = fastify.prismaReplica
  const publicPropertyWhere = { status: 'ACTIVE' as const }

  // Parallel fetch: cities, grouped counts, and total count (Section 6.5)
  const [cityRows, propertyCounts, totalPropertyCount] = await Promise.all([
    db.location.findMany({
      where: {
        type: 'CITY',
        isActive: true,
        parent: { is: { type: 'STATE', isActive: true } }
      },
      include: {
        parent: { select: { stateCode: true } }
      },
      orderBy: { name: 'asc' }
    }),
    db.property.groupBy({
      by: ['locationId'],
      where: { ...publicPropertyWhere, locationId: { not: null } },
      _count: { _all: true }
    }),
    db.property.count({ where: publicPropertyWhere })
  ])

  const countMap = new Map<string, number>()
  for (const group of propertyCounts) {
    if (group.locationId) {
      countMap.set(group.locationId, group._count._all)
    }
  }

  // Filter out cities with 0 eligible properties (Section 3.2)
  const activeCities: EnrichedCity[] = []
  for (const row of cityRows) {
    const count = countMap.get(row.id) ?? 0
    if (count >= 1) {
      activeCities.push({
        id: row.id,
        name: row.name,
        slug: row.slug,
        aliases: row.aliases,
        stateCode: row.parent?.stateCode ?? null,
        propertyCount: count,
        isPopular: row.isPopular,
        sortOrder: row.sortOrder
      })
    }
  }

  // Synthetic All India record (Section 3.1)
  const allIndiaItem: LocationItemOut = {
    slug: 'all-india',
    name: 'All India',
    propertyCount: totalPropertyCount
  }

  // Search mode: cities filtered in-memory
  if (q && q.trim().length > 0) {
    const matchingItems = filterCitiesByQuery(activeCities, q)
    const normalizedQ = normalizeLocationText(q)
    const matchesAllIndia =
      'all india'.includes(normalizedQ) || 'india'.includes(normalizedQ)
    return {
      items: matchesAllIndia ? [allIndiaItem, ...matchingItems] : matchingItems
    }
  }

  // Default mode: all cities alphabetically
  const sortedCities = [...activeCities].sort((a, b) =>
    a.name.localeCompare(b.name)
  )

  return {
    items: [allIndiaItem, ...sortedCities.map(toLocationItem)]
  }
}

/**
 * Resolves a location slug to its canonical db record for listing/home filters.
 * Returns null if slug is "all-india". Throws NotFoundError if slug is unknown.
 */
export async function resolveLocationSlug(
  fastify: FastifyInstance,
  slug: string
): Promise<{
  id: string
  name: string
  slug: string
  type: string
  stateCode: string | null
} | null> {
  if (toLocationSlug(slug) === 'all-india') return null

  const row = await findCityLocation(fastify.prismaReplica, slug)

  if (!row) {
    throw new NotFoundError('Location not found', 'LOCATION_NOT_FOUND')
  }

  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    type: row.type,
    stateCode:
      row.type === 'STATE' ? row.stateCode : (row.parent?.stateCode ?? null)
  }
}
