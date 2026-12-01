import { describe, expect, it } from 'vitest'
import type { ApprovalDocumentPreviewOut } from '../../../src/schemas/approvalDocuments'
import { groupApprovalWorkspaceDocuments } from '../../../src/modules/operations/reviewCases/approval/approvalWorkspaceDocuments'
import { reviewSubjectSnapshot } from '../../../src/modules/operations/reviewCases/approval/approvalWorkspace'

function document(
  checksum = 'a',
  sourceReferences?: ApprovalDocumentPreviewOut['sourceReferences']
): ApprovalDocumentPreviewOut {
  return {
    checksumSha256: checksum.repeat(64),
    documentType: 'OTHER',
    originalFilename: 'Document.pdf',
    mimeType: 'application/pdf',
    byteSize: '100',
    defaultIsPublic: false,
    sourceOrigin: 'SCRAPED',
    sourceLabel: 'Baanknet',
    url: 'https://example.com/temporary-preview',
    sourceReferences
  }
}

const propertyReference = {
  subjectScope: 'PROPERTY' as const,
  sourceDocumentId: 'property-doc',
  sourceUrl: 'https://example.com/property.pdf'
}
const auctionReference = {
  subjectScope: 'AUCTION' as const,
  sourceAuctionId: 'auction-123',
  sourceDocumentId: 'auction-doc',
  sourceUrl: 'https://example.com/auction.pdf'
}

describe('approval workspace documents', () => {
  it('groups legacy scraped documents with property documents and preserves explicit scopes', () => {
    const result = groupApprovalWorkspaceDocuments(
      [
        document('a', [propertyReference]),
        document('b', [auctionReference]),
        document('c'),
        { ...document('d'), sourceOrigin: 'ADMIN' }
      ],
      'auction-123'
    )
    expect(result.property.map((item) => item.checksumSha256)).toEqual([
      'a'.repeat(64),
      'c'.repeat(64)
    ])
    expect(result.auction.map((item) => item.checksumSha256)).toEqual([
      'b'.repeat(64)
    ])
    expect(result.unassigned.map((item) => item.checksumSha256)).toEqual([
      'd'.repeat(64)
    ])
  })

  it('handles missing origin and empty references from older ingestion without changing snapshots', () => {
    const legacy = { ...document('a', []), sourceOrigin: undefined }
    const result = groupApprovalWorkspaceDocuments([legacy])
    expect(result.property).toEqual([legacy])
    expect(result.auction).toEqual([])
    expect(result.unassigned).toEqual([])
    expect(reviewSubjectSnapshot({ title: 'House' }, result.property)).toEqual(
      reviewSubjectSnapshot({ title: 'House' }, [legacy])
    )
  })

  it('uses explicit auction scope when the same content also has an unscoped legacy copy', () => {
    const result = groupApprovalWorkspaceDocuments(
      [document('a'), document('a', [auctionReference])],
      'auction-123'
    )
    expect(result.property).toEqual([])
    expect(result.auction).toHaveLength(1)
    expect(result.unassigned).toEqual([])
    const otherAuction = groupApprovalWorkspaceDocuments(
      [document('a', [auctionReference])],
      'another'
    )
    expect(otherAuction).toEqual({ property: [], auction: [], unassigned: [] })
  })

  it('shows identical shared content once, preserving both source associations', () => {
    const result = groupApprovalWorkspaceDocuments(
      [document('a', [auctionReference]), document('a', [propertyReference])],
      'auction-123'
    )
    expect(result.property).toHaveLength(1)
    expect(result.property[0]!.sourceReferences).toEqual([
      auctionReference,
      propertyReference
    ])
    expect(result.auction).toEqual([])
  })

  it('excludes documents belonging only to another auction, including when no auction is selected', () => {
    expect(
      groupApprovalWorkspaceDocuments(
        [document('a', [auctionReference])],
        'another'
      ).auction
    ).toEqual([])
    expect(
      groupApprovalWorkspaceDocuments([document('a', [auctionReference])])
        .auction
    ).toEqual([])
  })

  it('preserves different files with the same filename', () => {
    expect(
      groupApprovalWorkspaceDocuments(
        [document('a', [auctionReference]), document('b', [auctionReference])],
        'auction-123'
      ).auction
    ).toHaveLength(2)
  })

  it('keeps snapshots stable across document order and signed-URL changes', () => {
    const first = reviewSubjectSnapshot({ title: 'House' }, [
      document('b'),
      document('a')
    ])
    const second = reviewSubjectSnapshot({ title: 'House' }, [
      { ...document('a'), url: 'https://example.com/another-preview' },
      document('b'),
      document('a')
    ])
    expect(first).toEqual(second)
    expect(first).toEqual({
      data: { title: 'House' },
      documentChecksums: ['a'.repeat(64), 'b'.repeat(64)]
    })
  })
  it('displays shared content in both cards while preserving the snapshot grouping', () => {
    const docs = [
      document('a', [propertyReference]),
      document('a', [auctionReference])
    ]
    const cards = groupApprovalWorkspaceDocuments(docs, 'auction-123', {
      includeSharedInAuction: true
    })
    expect(cards.property).toHaveLength(1)
    expect(cards.auction).toHaveLength(1)
    expect(cards.property[0]).toBe(cards.auction[0])
    const snapshots = groupApprovalWorkspaceDocuments(docs, 'auction-123')
    expect(snapshots.property).toHaveLength(1)
    expect(snapshots.auction).toEqual([])
    expect(
      groupApprovalWorkspaceDocuments(docs, 'another', {
        includeSharedInAuction: true
      }).auction
    ).toEqual([])
  })
})
