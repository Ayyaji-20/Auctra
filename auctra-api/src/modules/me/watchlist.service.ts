import type { FastifyInstance } from 'fastify'
import { NotFoundError } from '../../http/errors'
import {
  findActivePropertyIdByPublicId,
  findPropertyIdByPublicId,
  type WatchlistPropertyRow
} from '../../dao/property.dao'
import {
  createOrFindPropertySelection,
  deletePropertySelection,
  findUserPropertySelections
} from '../../dao/userPropertySelection.dao'
import type {
  WatchlistItemOut,
  WatchListOut,
  WatchlistPropertyOut,
  WatchlistSelectionOut
} from '../../interfaces/watchlist.interface'
import {
  PUBLISHABLE_AUCTION_STATUSES,
  selectCurrentAuction
} from '../catalogue/auctionVisibility'
import { selectPrimaryPublicPhoto } from '../discovery/primaryPublicPhoto'
import {
  areaOut,
  decimalString,
  toAsset
} from '../discovery/publicPropertyQuery.service'

export async function addToWatchlist(
  fastify: FastifyInstance,
  userId: string,
  propertyPublicId: string
): Promise<{ selection: WatchlistSelectionOut; created: boolean }> {
  const property = await findActivePropertyIdByPublicId(
    fastify.prisma,
    propertyPublicId
  )
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }

  const { record, created } = await createOrFindPropertySelection(
    fastify.prisma,
    userId,
    property.id,
    'WATCHLIST'
  )

  return {
    created,
    selection: {
      id: record.id,
      addedAt: record.addedAt.toISOString()
    }
  }
}

export async function removeFromWatchlist(
  fastify: FastifyInstance,
  userId: string,
  propertyPublicId: string
): Promise<void> {
  const property = await findPropertyIdByPublicId(
    fastify.prisma,
    propertyPublicId
  )
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }

  await deletePropertySelection(
    fastify.prisma,
    userId,
    property.id,
    'WATCHLIST'
  )
}

async function toWatchlistProperty(
  row: WatchlistPropertyRow
): Promise<WatchlistPropertyOut | null> {
  const auction = selectCurrentAuction(row.auctions)
  if (!auction) {
    return null
  }
  const photo = selectPrimaryPublicPhoto(row.documents)
  return {
    publicId: row.publicId,
    title: row.title ?? '',
    address: {
      locality: row.locality,
      city: row.city,
      stateCode: row.stateCode
    },
    reservePrice: auction.reservePrice.toString(),
    emdAmount: decimalString(auction.emdAmount),
    auctionStartsAt: auction.auctionStartsAt?.toISOString() ?? null,
    bankName: auction.bankName,
    possessionStatus: row.possessionStatus,
    area: areaOut(row.areaValue, row.areaUnit),
    thumbnail: photo ? await toAsset(photo) : null
  }
}

export async function listWatchlist(
  fastify: FastifyInstance,
  userId: string
): Promise<WatchListOut> {
  const rows = await findUserPropertySelections(
    fastify.prisma,
    userId,
    'WATCHLIST',
    PUBLISHABLE_AUCTION_STATUSES
  )

  const mapped = await Promise.all(
    rows.map(async (row): Promise<WatchlistItemOut | null> => {
      const property = await toWatchlistProperty(row.property)
      if (!property) {
        return null
      }
      return {
        id: row.id,
        addedAt: row.addedAt.toISOString(),
        property
      }
    })
  )

  return {
    items: mapped.filter((item): item is WatchlistItemOut => item !== null)
  }
}
