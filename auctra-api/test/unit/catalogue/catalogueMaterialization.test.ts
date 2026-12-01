import { describe, expect, it } from 'vitest'
import { ingestionRecordSchema } from '../../../src/modules/ingestion/contracts/v1'
import {
  auctionFieldsFromRecord,
  propertyFieldsFromRecord
} from '../../../src/modules/catalogue/catalogueMaterialization'
import { LISTING_FIELD_MAX } from '../../../src/modules/catalogue/listingFieldLimits'
import { loadFixtureById } from '../ingestion/v1/helpers'

describe('catalogue materialization from v1 records', () => {
  it('writes enriched optional fields and keeps isCorner null', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    const property = propertyFieldsFromRecord(record)
    const auction = auctionFieldsFromRecord(record)

    expect(property.locality).toBe('Bommasandra')
    expect(property.district).toBe('Bengaluru Urban')
    expect(property.subType).toBe('Flat')
    expect(property.builtUpAreaValue).toBe('1089.00')
    expect(property.builtUpAreaUnit).toBe('SQ_FT')
    expect(property.carpetAreaValue).toBeNull()
    expect(property.latitude).toBe('12.805252')
    expect(property.isCorner).toBeNull()
    expect(property.rooms).toBe(2)
    expect(property.amenities).toEqual(['Reserved Parking', 'Kids Play Area'])
    expect(property.symbolicPossessionOn).toEqual(
      new Date('2026-06-18T00:00:00.000Z')
    )
    expect(property.physicalPossessionOn).toBeNull()
    expect(auction.bankAddress).toBe('LIC BUILDING...')
    expect(auction.legalAction).toBe('Under SARFAESI')
    expect(auction.sourceAuctionId).toBeNull()
    expect(auction.emdStartsAt).toBeNull()
  })

  it('maps top-level assetClass independently of property.subType', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-asset-class-vehicle')
    )
    const property = propertyFieldsFromRecord(record)
    expect(property.assetClass).toBe('VEHICLE')
    expect(property.subType).toBe('Others')
    expect(property.propertyTypeCode).toBe('OTHER')
  })

  it('defaults omitted assetClass to PROPERTY', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-baanknet-stable-id')
    )
    expect(propertyFieldsFromRecord(record).assetClass).toBe('PROPERTY')
  })

  it('drops out-of-range coordinates instead of writing invalid decimals', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-baanknet-stable-id')
    )
    record.property.latitude = '100.0'
    record.property.longitude = '181.0'

    const property = propertyFieldsFromRecord(record)
    expect(property.latitude).toBeNull()
    expect(property.longitude).toBeNull()
  })

  it('persists address.state as ingested without uppercase or slice', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    record.property.address = {
      ...record.property.address,
      country: record.property.address?.country ?? 'IN',
      state: 'Himachal Pradesh'
    }
    expect(propertyFieldsFromRecord(record).stateCode).toBe('Himachal Pradesh')
  })

  it('persists city and locality within the observed VARCHAR caps', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    const city = `Bengaluru ${'x'.repeat(200)}`.slice(0, LISTING_FIELD_MAX.city)
    const locality = `Bommasandra ${'x'.repeat(200)}`.slice(
      0,
      LISTING_FIELD_MAX.locality
    )
    record.property.address = {
      ...record.property.address,
      country: record.property.address?.country ?? 'IN',
      city,
      locality
    }
    const property = propertyFieldsFromRecord(record)
    expect(property.city).toBe(city)
    expect(property.locality).toBe(locality)
  })

  it('maps omitted property and auction fields without inventing values', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-sparse-fields')
    )
    const property = propertyFieldsFromRecord(record)
    const auction = auctionFieldsFromRecord(record)

    expect(property.propertyTypeCode).toBe('')
    expect(property.addressLine).toBe('')
    expect(property.city).toBe('')
    expect(property.stateCode).toBe('')
    expect(property.countryCode).toBe('IN')
    expect(property.assetClass).toBe('PROPERTY')
    expect(auction.reservePrice).toBe('')
    expect(auction.currency).toBe('INR')
    expect(auction.auctionStartsAt).toBeNull()
    expect(auction.bankName).toBeNull()
    expect(auction.status).toBe('DRAFT')
  })
})
