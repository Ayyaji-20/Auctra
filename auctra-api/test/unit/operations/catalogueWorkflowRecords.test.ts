import { describe, expect, it } from 'vitest'
import type {
  WorkflowPropertyRecord,
  WorkflowReviewCaseRecord
} from '../../../src/dao/catalogueWorkflow.dao'
import { buildWorkflowRecords } from '../../../src/modules/operations/catalogue/catalogueWorkflowRecords'

const propertyId = '11111111-1111-4111-8111-111111111111'
const reviewCaseId = '22222222-2222-4222-8222-222222222222'

function reviewCase(
  overrides: Partial<WorkflowReviewCaseRecord> = {}
): WorkflowReviewCaseRecord {
  return {
    id: reviewCaseId,
    referenceNumber: 3189n,
    status: 'OPEN',
    canonicalPropertyId: null,
    approvalCycle: 1,
    approvalState: null,
    submittedForApprovalAt: null,
    recrawlReset: true,
    awaitingPublishAt: null,
    openedAt: new Date('2026-10-17T00:00:00Z'),
    closedAt: null,
    updatedAt: new Date('2026-10-27T00:00:00Z'),
    approvalSteps: [
      {
        cycle: 1,
        level: 1,
        status: 'CANCELLED',
        decidedBy: null
      }
    ],
    candidates: [
      {
        status: 'DRAFT',
        linkedPropertyId: null,
        linkedSourceListingId: null,
        rawData: {},
        normalizedData: {
          property: { title: '2 BHK Flat' },
          auction: {
            auctionStartsAt: '2026-11-07T16:01:00.000Z',
            reservePrice: { amount: '26200000', currency: 'INR' }
          }
        },
        correctedData: null,
        batch: { crawlRun: { source: { code: 'BAANKNET' } } }
      }
    ],
    ...overrides
  }
}

function property(): WorkflowPropertyRecord {
  return {
    id: propertyId,
    publicId: 'pub-3',
    referenceNumber: 3n,
    title: '2 BHK Flat',
    addressLine: 'Block H',
    city: 'New Delhi',
    stateCode: 'DL',
    propertyTypeCode: 'RESIDENTIAL',
    status: 'DRAFT',
    unpublishedAt: null,
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    auctions: []
  }
}

function rowsFor(
  reviewCases: WorkflowReviewCaseRecord[],
  properties: WorkflowPropertyRecord[] = []
) {
  return buildWorkflowRecords({
    properties,
    reviewCases,
    approvedAuctionIds: new Map(),
    includeReviews: true
  })
}

describe('buildWorkflowRecords', () => {
  it('keeps an in-progress approval in properties and auctions', () => {
    const rows = rowsFor([
      reviewCase({
        recrawlReset: false,
        submittedForApprovalAt: new Date('2026-10-20T00:00:00Z'),
        approvalSteps: [
          { cycle: 1, level: 1, status: 'PENDING', decidedBy: null }
        ]
      })
    ])
    expect(rows.map((row) => row.kind).sort()).toEqual(['AUCTION', 'PROPERTY'])
    expect(rows.every((row) => row.source === 'review')).toBe(true)
  })

  it('drops a review a new crawl returned to draft', () => {
    expect(rowsFor([reviewCase()])).toEqual([])
  })

  it('leaves the stored property when the update was returned to draft', () => {
    const rows = rowsFor(
      [reviewCase({ canonicalPropertyId: propertyId })],
      [property()]
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: propertyId,
      kind: 'PROPERTY',
      source: 'catalogue',
      reference: 'PROP-000003'
    })
  })
})
