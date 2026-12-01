import { describe, expect, it } from 'vitest'
import { buildNewsletterEmail } from '../../../src/modules/newsletter/newsletterEmailBuilder.service'
import { Prisma } from '@prisma/client'

describe('newsletterEmailBuilder', () => {
  const subscriptionId = '7b4e3f1a-9a8c-4e6f-8d2b-1c3a5e7f9a1b'
  const tokenVersion = 1

  it('renders correctly with 0 properties (empty state message)', async () => {
    const result = await buildNewsletterEmail({
      subscriptionId,
      tokenVersion,
      properties: []
    })

    expect(result.subject).toContain(
      'Auctra Digest: Your Property Search Update'
    )
    expect(result.text).toContain(
      'No new or updated properties matching your criteria were found this week'
    )
    expect(result.text).toContain(
      '/api/v1/public/newsletter/unsubscribe?token='
    )
    expect(result.html).toContain('No new matches this cycle')
    expect(result.html).toContain('Here is your property alert.')
    expect(result.html).not.toContain('{{summary}}')
    expect(result.html).not.toContain('View')
    expect(result.html).toContain(
      '/api/v1/public/newsletter/unsubscribe?token='
    )
  })

  it('renders correctly with matching properties', async () => {
    const properties = [
      {
        id: 'prop-1',
        publicId: 'pub-prop-1',
        title: '3 BHK Apartment in Whitefield',
        city: 'Bengaluru',
        locality: 'Whitefield',
        propertyTypeCode: 'APARTMENT',
        publicSnapshotVersion: 1,
        status: 'ACTIVE',
        rooms: 3,
        reservePrice: new Prisma.Decimal('7500000'),
        auctionStartsAt: new Date('2026-10-20T10:00:00.000Z'),
        photoUrls: ['/auctra-storage/photo1.jpg']
      }
    ]

    const result = await buildNewsletterEmail({
      subscriptionId,
      tokenVersion,
      properties
    })

    expect(result.subject).toContain('1 New Auction Property')
    expect(result.text).toContain('3 BHK Apartment in Whitefield')
    expect(result.text).toContain('75,00,000')
    expect(result.html).toContain('1 property matches your saved search.')
    expect(result.html).toContain('3 BHK Apartment in Whitefield')
    expect(result.html).toContain('75,00,000')
    expect(result.html).not.toContain('{{summary}}')
    expect(result.html).not.toContain('{{listings}}')
    expect(result.html).not.toContain('View')
    expect(result.html).not.toContain('/properties/pub-prop-1')
    expect(result.text).not.toContain('/properties/pub-prop-1')
  })
})
