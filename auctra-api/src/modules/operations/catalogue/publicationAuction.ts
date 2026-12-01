import { auctionReference } from './catalogueVisibility'
import { isPlainObject } from '../../../shared/objects'
import { reviewSubjectsFromState } from '../../../schemas/reviewCaseApprovalState'

type Auction = {
  id: string
  referenceNumber: bigint | number
  auctionStartsAt: Date | null
  sourceAuctionId: string | null
}
type Case = {
  id: string
  approvalCycle: number
  approvalState: unknown
  awaitingPublishAt: Date | null
}

export function publicationAuctionFor(
  reviewCase: Case,
  auctions: Auction[],
  materialization: unknown
) {
  const reviewed = reviewSubjectsFromState(
    reviewCase.approvalState,
    reviewCase.id
  ).find(
    (item) => item.cycle === reviewCase.approvalCycle && item.kind === 'AUCTION'
  )
  if (reviewed && reviewed.status !== 'APPROVED') return null
  const snapshot =
    reviewed &&
    isPlainObject(reviewed.snapshotData) &&
    isPlainObject(reviewed.snapshotData.data)
      ? reviewed.snapshotData.data
      : null
  const sourceId =
    typeof snapshot?.sourceAuctionId === 'string'
      ? snapshot.sourceAuctionId
      : null
  const boundId =
    isPlainObject(materialization) &&
    typeof materialization.auctionId === 'string'
      ? materialization.auctionId
      : null
  const auction = reviewCase.awaitingPublishAt
    ? sourceId
      ? auctions.find((item) => item.sourceAuctionId === sourceId)
      : undefined
    : boundId
      ? auctions.find((item) => item.id === boundId)
      : sourceId
        ? auctions.find((item) => item.sourceAuctionId === sourceId)
        : !reviewed && auctions.length === 1
          ? auctions[0]
          : undefined
  if (reviewCase.awaitingPublishAt && snapshot)
    return {
      auctionId: auction?.id ?? null,
      reference: auction
        ? auctionReference(auction)
        : sourceId
          ? 'Source auction ' + sourceId
          : 'Manual auction',
      startsAt:
        typeof snapshot.auctionStartsAt === 'string'
          ? snapshot.auctionStartsAt
          : null
    }
  return auction
    ? {
        auctionId: auction.id,
        reference: auctionReference(auction),
        startsAt: auction.auctionStartsAt?.toISOString() ?? null
      }
    : null
}
