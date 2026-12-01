import { randomUUID } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { publicationAuctionFor } from '../../../src/modules/operations/catalogue/publicationAuction'
import { reviewApprovalState } from '../../../src/schemas/reviewCaseApprovalState'

const id = randomUUID(),
  now = new Date('2026-10-26T10:00:00Z')
const auctions = [
  {
    id: 'old',
    referenceNumber: 1n,
    sourceAuctionId: 'source-old',
    auctionStartsAt: now
  },
  {
    id: 'reviewed',
    referenceNumber: 2n,
    sourceAuctionId: 'source-new',
    auctionStartsAt: now
  }
]
function review(
  data: Record<string, unknown> = {},
  status: 'APPROVED' | 'PENDING' = 'APPROVED'
) {
  return {
    id,
    approvalCycle: 1,
    awaitingPublishAt: null as Date | null,
    approvalState: reviewApprovalState([
      {
        id: randomUUID(),
        reviewCaseId: id,
        cycle: 1,
        kind: 'AUCTION',
        status,
        subjectKey: 'selected',
        revision: 1,
        contentHash: 'a'.repeat(64),
        snapshotData: { data: JSON.parse(JSON.stringify(data)) },
        createdAt: now,
        updatedAt: now
      }
    ])
  }
}
describe('publication confirmation target', () => {
  it('identifies the bound auction rather than the first linked auction', () => {
    expect(
      publicationAuctionFor(review(), auctions, { auctionId: 'reviewed' })
    ).toMatchObject({ auctionId: 'reviewed', reference: 'AUC-000002' })
  })
  it('does not replace a missing bound auction with another linked auction', () => {
    expect(
      publicationAuctionFor(review(), auctions, { auctionId: 'missing' })
    ).toBeNull()
  })
  it('does not present a pending auction as ready to publish', () => {
    expect(
      publicationAuctionFor(review({}, 'PENDING'), auctions, {
        auctionId: 'reviewed'
      })
    ).toBeNull()
  })
  it('shows the reviewed source identity and new date for an update not materialized yet', () => {
    const current = review({
      sourceAuctionId: 'new-source',
      auctionStartsAt: '2026-12-01T10:00:00Z'
    })
    current.awaitingPublishAt = now
    expect(
      publicationAuctionFor(current, auctions, { auctionId: 'old' })
    ).toEqual({
      auctionId: null,
      reference: 'Source auction new-source',
      startsAt: '2026-12-01T10:00:00Z'
    })
  })
  it('supports a manual reviewed update without inventing a source ID', () => {
    const current = review({ auctionStartsAt: now.toISOString() })
    current.awaitingPublishAt = now
    expect(publicationAuctionFor(current, auctions, null)).toEqual({
      auctionId: null,
      reference: 'Manual auction',
      startsAt: now.toISOString()
    })
  })
  it('supports an unambiguous legacy auction', () => {
    expect(
      publicationAuctionFor(
        { ...review(), approvalState: null },
        [auctions[0]!],
        null
      )?.auctionId
    ).toBe('old')
  })
  it('never arbitrarily chooses among legacy auctions', () => {
    expect(
      publicationAuctionFor(
        { ...review(), approvalState: null },
        auctions,
        null
      )
    ).toBeNull()
  })
})
