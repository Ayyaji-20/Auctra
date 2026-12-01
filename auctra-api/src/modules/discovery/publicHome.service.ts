import type { FastifyInstance } from 'fastify'
import type {
  HomeLocationOut,
  PublicHomeOut
} from '../../interfaces/publicHome.interface'
import type { ListPublicPropertiesFilters } from '../../interfaces/publicProperty.interface'
import { countPublicSearchMatches } from '../../dao/publicPropertySearch.dao'
import { resolveLocationSlug } from './locations.service'
import { listPublicProperties } from './publicPropertyList.service'
import { buildPublicSearchWhere } from './publicPropertySearchQuery'

const NEW_IN_MARKET_PERIOD_DAYS = 2
const HOME_AUCTIONS_LIMIT = 12
const MAX_COUNTED_MATCHES = 10_000
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000 //5.5 hours difference between UTC and IST converted in ms

export function getIstMonthRange(now: Date = new Date()) {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS)
  const year = istNow.getUTCFullYear()
  const month = istNow.getUTCMonth()

  const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`
  const nextMonthStartUtc = new Date(
    Date.UTC(year, month + 1, 1, 0, 0, 0, 0) - IST_OFFSET_MS
  )
  return { monthStr, nextMonthStartUtc }
}

export async function getPublicHomeData(
  fastify: FastifyInstance,
  locationSlug?: string
): Promise<PublicHomeOut> {
  const db = fastify.prismaReplica
  const now = new Date()

  // 1. Resolve location (defaults to All India if omitted or 'all-india')
  const slugToResolve =
    locationSlug && locationSlug.trim().length > 0
      ? locationSlug.trim()
      : 'all-india'
  const resolved = await resolveLocationSlug(fastify, slugToResolve)

  const locationOut: HomeLocationOut = resolved
    ? { slug: resolved.slug, name: resolved.name }
    : { slug: 'all-india', name: 'All India' }

  const locationId = resolved?.id
  const { monthStr } = getIstMonthRange(now)

  // Same WHERE as the listing, so each card matches the list it opens.
  const countWhere = (filters: ListPublicPropertiesFilters) =>
    countPublicSearchMatches(
      db,
      buildPublicSearchWhere({ locationId, ...filters }, { fuzzy: false, now }),
      MAX_COUNTED_MATCHES
    )

  // First page of the list; "Load more" continues on /properties with nextCursor.
  const [auctions, newInMarketCount, auctionCalendarCount] = await Promise.all([
    listPublicProperties(
      fastify,
      { locationId },
      { limit: HOME_AUCTIONS_LIMIT }
    ),
    countWhere({ listedWithinDays: NEW_IN_MARKET_PERIOD_DAYS }),
    countWhere({ auctionMonth: monthStr })
  ])

  return {
    location: locationOut,
    highlights: {
      newInMarket: {
        count: newInMarketCount,
        periodDays: NEW_IN_MARKET_PERIOD_DAYS
      },
      auctionCalendar: {
        count: auctionCalendarCount,
        month: monthStr
      }
    },
    auctions: {
      items: auctions.items,
      total: auctions.total,
      totalCapped: auctions.totalCapped,
      nextCursor: auctions.nextCursor
    }
  }
}
