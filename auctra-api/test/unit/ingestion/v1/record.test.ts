import { describe, expect, it } from 'vitest'
import { LISTING_FIELD_MAX } from '../../../../src/modules/catalogue/listingFieldLimits'
import {
  RECORD_ERROR_CODES,
  ingestionRecordSchema,
  validateRecord
} from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixtureById } from './helpers'

describe('ingestion contract v1 record validation', () => {
  it('accepts the canonical BAANKNET record fixture', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
  })

  it('accepts enriched optional property and auction fields', () => {
    const record = loadFixtureById('record.valid-enriched-fields')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.property.isCorner).toBeNull()
    expect(parsed.property.address?.locality).toBe('Bommasandra')
    expect(parsed.documents[0]?.isPrimary).toBe(true)
  })

  it('accepts owner and borrower PII on property and contact on auction', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      property: Record<string, unknown>
      auction: Record<string, unknown>
    }
    record.property.ownerName = 'Owner Example'
    record.property.borrowerName = 'Borrower Example'
    record.property.borrowerAddress = 'Borrower address line'
    record.property.guarantorName = 'Guarantor Example'
    record.property.guarantorAddress = 'Guarantor address line'
    record.auction.contactName = 'Inspection Officer'
    record.auction.contactPhone = '9999999999'
    const result = validateRecord(record)
    expect(result.status).toBe('VALID')
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.property.borrowerName).toBe('Borrower Example')
    expect(parsed.auction.contactPhone).toBe('9999999999')
  })

  it('accepts ownershipOfProperty, pricePerSqFeet, and indicativeMarketValue', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      property: Record<string, unknown>
      auction: Record<string, unknown>
    }
    record.property.ownershipOfProperty = 'Borrower'
    record.property.pricePerSqFeet = 4500.5
    record.auction.indicativeMarketValue = {
      amount: '7500000',
      currency: 'INR'
    }
    const result = validateRecord(record)
    expect(result.status).toBe('VALID')
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.property.ownershipOfProperty).toBe('Borrower')
    expect(parsed.property.pricePerSqFeet).toBe(4500.5)
    expect(parsed.auction.indicativeMarketValue).toEqual({
      amount: '7500000',
      currency: 'INR'
    })
  })

  it('rejects unknown property keys that are not in the Auctra contract', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      property: Record<string, unknown>
    }
    record.property.secretInternalFlag = 'must-not-ingest'
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
  })

  it('accepts records with omitted optional fields', () => {
    const record = loadFixtureById('record.missing-optional-fields')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
  })

  it('accepts sparse property and auction objects as valid', () => {
    const record = loadFixtureById('record.valid-sparse-fields')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.property.propertyType).toBeUndefined()
    expect(parsed.property.address).toBeUndefined()
    expect(parsed.auction.bankName).toBeUndefined()
    expect(parsed.auction.reservePrice).toBeUndefined()
    expect(parsed.assetClass).toBeUndefined()
  })

  it('rejects unknown propertyType values', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      property: { propertyType?: string }
    }
    record.property.propertyType = 'BOAT'
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
    if (result.status === 'INVALID') {
      expect(
        result.errors.some(
          (error) =>
            error.code === RECORD_ERROR_CODES.INVALID_ENUM_VALUE &&
            error.path === 'property.propertyType'
        )
      ).toBe(true)
    }
  })

  it('accepts compass facing codes and rejects display labels', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      property: { facing?: string }
    }
    record.property.facing = 'NE'
    expect(validateRecord(record).status).toBe('VALID')

    record.property.facing = 'North-East'
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
    if (result.status === 'INVALID') {
      expect(
        result.errors.some(
          (error) =>
            error.code === RECORD_ERROR_CODES.INVALID_ENUM_VALUE &&
            error.path === 'property.facing'
        )
      ).toBe(true)
    }
  })

  it('rejects missing required fields with stable codes and paths', () => {
    const record = loadFixtureById('record.missing-required-field')
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
    if (result.status === 'INVALID') {
      expect(
        result.errors.some(
          (error) => error.code === RECORD_ERROR_CODES.MISSING_REQUIRED_FIELD
        )
      ).toBe(true)
      expect(result.errors.some((error) => error.path === 'sourceUrl')).toBe(
        true
      )
    }
  })

  it('accepts changed auction fields when source identity is unchanged', () => {
    const record = loadFixtureById('record.changed-auction-fields')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
  })

  it('accepts fingerprint identity records when fallback fields are present', () => {
    const record = loadFixtureById('record.fingerprint-identity')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
  })

  it('parses record replay fixtures identically on second parse', () => {
    const record = loadFixtureById('record.replay-exact')
    expect(validateRecord(record)).toEqual(validateRecord(record))
  })

  it('rejects invalid money types with stable record error codes', () => {
    const record = loadFixtureById('record.invalid-money-type')
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
    if (result.status === 'INVALID') {
      expect(
        result.errors.some(
          (error) => error.code === RECORD_ERROR_CODES.INVALID_FIELD_TYPE
        )
      ).toBe(true)
      expect(
        result.errors.some((error) =>
          error.path.includes('reservePrice.amount')
        )
      ).toBe(true)
      expect(
        result.errors.every(
          (error) => error.message === 'Field has an invalid type'
        )
      ).toBe(true)
    }
  })

  it('rejects invalid timestamps with stable record error codes', () => {
    const record = loadFixtureById('record.invalid-timestamp')
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
    if (result.status === 'INVALID') {
      expect(
        result.errors.some(
          (error) => error.code === RECORD_ERROR_CODES.INVALID_TIMESTAMP
        )
      ).toBe(true)
      expect(result.errors.some((error) => error.path === 'observedAt')).toBe(
        true
      )
      expect(
        result.errors.every(
          (error) =>
            error.message === 'Timestamp must be an ISO-8601 UTC string'
        )
      ).toBe(true)
    }
  })

  it('returns safe record error messages without internal parser details', () => {
    const unsafePattern = /stack|ZodError|received (undefined|null)/i
    const fixtures = [
      'record.missing-required-field',
      'record.invalid-money-type',
      'record.invalid-timestamp'
    ] as const

    for (const fixtureId of fixtures) {
      const result = validateRecord(loadFixtureById(fixtureId))
      expect(result.status).toBe('INVALID')
      if (result.status === 'INVALID') {
        for (const error of result.errors) {
          expect(Object.keys(error).sort()).toEqual(['code', 'message', 'path'])
          expect(error.message).not.toMatch(unsafePattern)
        }
      }
    }
  })

  it('uses camelCase field names from fixtures', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as Record<
      string,
      unknown
    >
    expect(Object.keys(record)).toEqual([
      'recordKey',
      'sourceRecordId',
      'sourcePropertyId',
      'sourceUrl',
      'observedAt',
      'identity',
      'hashes',
      'property',
      'auction',
      'documents'
    ])
  })

  it('accepts vehicle assetClass without changing source subType', () => {
    const record = loadFixtureById('record.valid-asset-class-vehicle')
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.assetClass).toBe('VEHICLE')
    expect(parsed.property.subType).toBe('Others')
    expect(parsed.property.propertyType).toBe('OTHER')
  })

  it('treats omitted assetClass as valid and independent of subType', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      assetClass?: string
      property: { subType?: string }
    }
    expect(record.assetClass).toBeUndefined()
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.assetClass).toBeUndefined()
    expect(parsed.property.subType).toBeUndefined()
  })

  it('rejects unknown assetClass values', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id') as {
      assetClass?: string
    }
    record.assetClass = 'BOAT'
    const result = validateRecord(record)
    expect(result.status).toBe('INVALID')
    if (result.status === 'INVALID') {
      expect(
        result.errors.some(
          (error) =>
            error.code === RECORD_ERROR_CODES.INVALID_ENUM_VALUE &&
            error.path === 'assetClass'
        )
      ).toBe(true)
    }
  })

  it('keeps listing text as sent and rejects over-long values instead of trimming', () => {
    const record = loadFixtureById('record.valid-enriched-fields') as {
      property: {
        title?: string | null
        address?: { city?: string; locality?: string | null; state?: string }
      }
      auction: { bankAddress?: string | null }
    }
    const city = `Bengaluru ${'x'.repeat(200)}`.slice(0, LISTING_FIELD_MAX.city)
    const locality = `Bommasandra ${'x'.repeat(200)}`.slice(
      0,
      LISTING_FIELD_MAX.locality
    )
    const bankAddress = 'A'.repeat(LISTING_FIELD_MAX.bankAddress)
    const title = `Flat for sale ${'details '.repeat(80)}`.trim()
    record.property.title = title
    record.property.address = {
      ...record.property.address,
      city,
      locality,
      state: 'Himachal Pradesh'
    }
    record.auction.bankAddress = bankAddress
    expect(validateRecord(record)).toEqual({ status: 'VALID', errors: [] })
    const parsed = ingestionRecordSchema.parse(record)
    expect(parsed.property.title).toBe(title)
    expect(parsed.property.address?.city).toBe(city)
    expect(parsed.property.address?.locality).toBe(locality)
    expect(parsed.property.address?.state).toBe('Himachal Pradesh')
    expect(parsed.auction.bankAddress).toBe(bankAddress)

    record.property.address = {
      ...record.property.address,
      city: 'c'.repeat(LISTING_FIELD_MAX.city + 1)
    }
    expect(validateRecord(record).status).toBe('INVALID')
    record.property.address = { ...record.property.address, city }
    record.auction.bankAddress = 'A'.repeat(LISTING_FIELD_MAX.bankAddress + 1)
    expect(validateRecord(record).status).toBe('INVALID')
  })
})
