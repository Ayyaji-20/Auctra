import { describe, expect, it } from 'vitest'
import {
  collectPublishabilityIssues,
  type PublishabilityInput
} from '../../../src/modules/operations/properties/propertyPublishGuards'
import { selectCurrentAuction } from '../../../src/modules/catalogue/auctionVisibility'

function baseInput(
  overrides: Partial<PublishabilityInput> = {}
): PublishabilityInput {
  return {
    property: {
      status: 'DRAFT',
      addressLine: '12 MG Road',
      city: 'Bengaluru',
      stateCode: 'KA',
      propertyTypeCode: 'RESIDENTIAL',
      title: 'Auction flat'
    },
    listings: [{ status: 'ACTIVE' }],
    auctions: [
      {
        status: 'SCHEDULED',
        reservePrice: '1500000.00',
        auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
        auctionEndsAt: new Date('2026-09-02T10:00:00Z')
      }
    ],
    documents: [],
    ...overrides
  }
}

describe('propertyLifecycle publishability', () => {
  it('accepts a complete draft property', () => {
    expect(collectPublishabilityIssues(baseInput())).toEqual([])
  })

  it('rejects an archived property', () => {
    const issues = collectPublishabilityIssues(
      baseInput({
        property: {
          ...baseInput().property,
          status: 'ARCHIVED'
        }
      })
    )
    expect(issues).toContainEqual({
      path: 'property.status',
      message: 'Only DRAFT properties can be published'
    })
  })

  it('rejects a missing title', () => {
    const issues = collectPublishabilityIssues(
      baseInput({
        property: { ...baseInput().property, title: null }
      })
    )
    expect(issues.some((issue) => issue.path === 'property.title')).toBe(true)
  })

  it('rejects when there is no active listing', () => {
    const issues = collectPublishabilityIssues(
      baseInput({ listings: [{ status: 'ARCHIVED' }] })
    )
    expect(issues.some((issue) => issue.path === 'sourceListings')).toBe(true)
  })

  it('rejects when there is no publishable auction', () => {
    const issues = collectPublishabilityIssues(
      baseInput({
        auctions: [
          {
            status: 'DRAFT',
            reservePrice: '1',
            auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
            auctionEndsAt: null
          }
        ]
      })
    )
    expect(issues.some((issue) => issue.path === 'auctions')).toBe(true)
  })

  it('rejects auction end before start', () => {
    const issues = collectPublishabilityIssues(
      baseInput({
        auctions: [
          {
            status: 'SCHEDULED',
            reservePrice: '1',
            auctionStartsAt: new Date('2026-09-02T10:00:00Z'),
            auctionEndsAt: new Date('2026-09-01T10:00:00Z')
          }
        ]
      })
    )
    expect(issues.some((issue) => issue.path === 'auction.auctionEndsAt')).toBe(
      true
    )
  })

  it('rejects a public document that is not approved', () => {
    const issues = collectPublishabilityIssues(
      baseInput({
        documents: [{ isPublic: true, reviewStatus: 'PENDING' }]
      })
    )
    expect(issues.some((issue) => issue.path === 'documents')).toBe(true)
  })

  it('rejects an already live property', () => {
    const issues = collectPublishabilityIssues(
      baseInput({
        property: {
          ...baseInput().property,
          status: 'ACTIVE'
        }
      })
    )
    expect(issues.some((issue) => issue.path === 'property.status')).toBe(true)
  })

  it('selects the latest eligible auction as current', () => {
    const current = selectCurrentAuction([
      {
        status: 'SCHEDULED',
        reservePrice: '1',
        auctionStartsAt: new Date('2026-09-01T10:00:00Z'),
        auctionEndsAt: null
      },
      {
        status: 'OPEN',
        reservePrice: '2',
        auctionStartsAt: new Date('2026-09-10T10:00:00Z'),
        auctionEndsAt: null
      }
    ])
    expect(current?.reservePrice).toBe('2')
  })
})
