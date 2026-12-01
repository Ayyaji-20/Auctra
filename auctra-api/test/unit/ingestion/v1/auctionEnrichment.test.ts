import { describe, expect, it } from 'vitest'
import {
  ingestionRecordSchema,
  validateRecord
} from '../../../../src/modules/ingestion/contracts/v1'
import {
  auctionFieldsFromRecord,
  propertyFieldsFromRecord,
  auctionUpdateDataFromRecord,
  propertyUpdateDataFromRecord
} from '../../../../src/modules/catalogue/catalogueMaterialization'
import { loadFixtureById } from './helpers'

describe('auction enrichment contract and materialization', () => {
  it('retains loan false, distinct officers and the four business rules', () => {
    const input = loadFixtureById('record.valid-auction-enrichment')
    expect(validateRecord(input)).toEqual({ status: 'VALID', errors: [] })
    const record = ingestionRecordSchema.parse(input)
    expect(propertyFieldsFromRecord(record).isLoanAvailable).toBe(false)
    expect(auctionFieldsFromRecord(record)).toMatchObject({
      generalOfficerName: 'General officer example',
      generalOfficerDesignation: 'Manager',
      incrementPrice: '10000.00',
      incrementPriceDuringExtension: '10000.00',
      extensionTriggerWindowMinutes: 10,
      extensionDurationMinutes: 10
    })
    expect(record.documents[0]?.sourceReferences?.[0]).toMatchObject({
      subjectScope: 'AUCTION',
      sourceAuctionId: '368955'
    })
  })

  it('accepts legacy records without inventing values', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-baanknet-stable-id')
    )
    expect(propertyFieldsFromRecord(record).isLoanAvailable).toBeNull()
    expect(auctionFieldsFromRecord(record).incrementPrice).toBeNull()
    expect(auctionUpdateDataFromRecord(record).incrementPrice).toBeUndefined()
    expect(
      propertyUpdateDataFromRecord(record, 'actor').isLoanAvailable
    ).toBeUndefined()
  })

  it.each([-1, 1.5, true, '10', Number.POSITIVE_INFINITY])(
    'rejects invalid minute value %s',
    (value) => {
      const input = loadFixtureById('record.valid-auction-enrichment') as {
        auction: Record<string, unknown>
      }
      input.auction.extensionDurationMinutes = value
      expect(validateRecord(input).status).toBe('INVALID')
    }
  )

  it('preserves zero minutes and explicit null', () => {
    const input = loadFixtureById('record.valid-auction-enrichment') as {
      auction: Record<string, unknown>
    }
    input.auction.extensionDurationMinutes = 0
    input.auction.incrementPrice = null
    expect(validateRecord(input).status).toBe('VALID')
    const parsed = ingestionRecordSchema.parse(input)
    expect(auctionFieldsFromRecord(parsed).extensionDurationMinutes).toBe(0)
    expect(auctionFieldsFromRecord(parsed).incrementPrice).toBeNull()
  })

  it('rejects an attachment from a different auction', () => {
    const input = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-auction-enrichment')
    )
    input.auction.sourceAuctionId = 'other-event'
    expect(validateRecord(input).status).toBe('INVALID')
  })

  it('requires the auction ID on an auction attachment', () => {
    const input = loadFixtureById('record.valid-auction-enrichment') as {
      documents: Array<Record<string, unknown>>
    }
    input.documents[0]!.sourceReferences = [
      {
        subjectScope: 'AUCTION',
        sourceDocumentId: 'notice',
        sourceUrl: 'https://example.invalid/notice.pdf'
      }
    ]
    expect(validateRecord(input).status).toBe('INVALID')
  })

  it.each(['-1.00', 'NaN', '10000000000000000.00'])(
    'rejects invalid bid increment %s',
    (amount) => {
      const input = ingestionRecordSchema.parse(
        loadFixtureById('record.valid-auction-enrichment')
      )
      input.auction.incrementPrice = { amount, currency: 'INR' }
      expect(validateRecord(input).status).toBe('INVALID')
    }
  )

  it('rejects a bid increment in a different currency', () => {
    const input = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-auction-enrichment')
    )
    input.auction.incrementPrice = { amount: '100.00', currency: 'USD' }
    expect(validateRecord(input).status).toBe('INVALID')
  })
})
