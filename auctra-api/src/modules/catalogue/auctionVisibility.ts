import type { AuctionStatus } from '@prisma/client'

export const PUBLISHABLE_AUCTION_STATUSES: readonly AuctionStatus[] = [
  'SCHEDULED',
  'OPEN',
  'CLOSED'
]

export type AuctionVisibilityInput = {
  status: AuctionStatus
  auctionStartsAt: Date | null
}

export function selectCurrentAuction<T extends AuctionVisibilityInput>(
  auctions: T[]
): T | null {
  const eligible = auctions.filter((auction) =>
    PUBLISHABLE_AUCTION_STATUSES.includes(auction.status)
  )
  if (eligible.length === 0) {
    return null
  }
  return [...eligible].sort((left, right) => {
    const leftTime = left.auctionStartsAt?.getTime() ?? 0
    const rightTime = right.auctionStartsAt?.getTime() ?? 0
    return rightTime - leftTime
  })[0]
}
