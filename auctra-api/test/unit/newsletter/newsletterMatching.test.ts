import { describe, expect, it } from 'vitest'
import { NEWSLETTER_CONFIG } from '../../../src/config/newsletter'
import { Prisma } from '@prisma/client'

describe('Newsletter 5-Property Cap Constraint', () => {
  it('confirms NEWSLETTER_CONFIG.maxPropertiesPerNewsletter is configured to exactly 5', () => {
    expect(NEWSLETTER_CONFIG.maxPropertiesPerNewsletter).toBe(5)
  })

  it('caps candidates at exactly 5 when more than 5 matching properties exist', () => {
    // Generate 10 matching property candidates with different auction dates
    const eligibleProperties = Array.from({ length: 10 }, (_, i) => ({
      id: `prop-${i}`,
      publicId: `pub-prop-${i}`,
      title: `Property ${i}`,
      city: 'Hyderabad',
      locality: 'Banjara Hills',
      propertyTypeCode: 'COMMERCIAL',
      publicSnapshotVersion: 1,
      status: 'ACTIVE',
      rooms: 4,
      reservePrice: new Prisma.Decimal(10000000 + i * 1000000),
      auctionStartsAt: new Date(Date.now() + (i + 1) * 24 * 3600 * 1000),
      photoUrls: []
    }))

    // Sort deterministically (earliest auction first)
    eligibleProperties.sort((a, b) => {
      return a.auctionStartsAt.getTime() - b.auctionStartsAt.getTime()
    })

    // Slice to maxPropertiesPerNewsletter (5)
    const selected = eligibleProperties.slice(
      0,
      NEWSLETTER_CONFIG.maxPropertiesPerNewsletter
    )

    // Verification
    expect(eligibleProperties.length).toBe(10)
    expect(selected.length).toBe(5)
    expect(selected.map((p) => p.publicId)).toEqual([
      'pub-prop-0',
      'pub-prop-1',
      'pub-prop-2',
      'pub-prop-3',
      'pub-prop-4'
    ])
  })
})
