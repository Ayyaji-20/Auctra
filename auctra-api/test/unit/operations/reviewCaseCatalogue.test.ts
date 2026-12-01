import { describe, expect, it } from 'vitest'
import type { Auction, Property } from '@prisma/client'
import { ingestionRecordSchema } from '../../../src/modules/ingestion/contracts/v1'
import {
  auctionFieldsFromRecord,
  propertyFieldsFromRecord
} from '../../../src/modules/catalogue/catalogueMaterialization'
import {
  buildExistingCatalogueOut,
  catalogueEffectiveFromRecords
} from '../../../src/modules/operations/reviewCases/reviewCaseCatalogue.service'
import {
  buildUnionFromContributions,
  CATALOGUE_SOURCE_CODE
} from '../../../src/modules/operations/reviewCases/candidateUnion'
import { loadFixtureById } from '../ingestion/v1/helpers'

function propertyFromRecordFields(
  fields: ReturnType<typeof propertyFieldsFromRecord>
): Property {
  return {
    id: 'property-1',
    publicId: 'public-1',
    ...fields,
    surveyNumber: null,
    unitNumber: null,
    status: 'ACTIVE',
    publishedAt: null,
    publishedById: null,
    unpublishedAt: null,
    unpublishedById: null,
    unpublishReason: null,
    publicSnapshotVersion: 1,
    archivedAt: null,
    archivedById: null,
    archiveReason: null,
    version: 1,
    createdById: 'user-1',
    updatedById: 'user-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z')
  } as unknown as Property
}

function auctionFromRecordFields(
  fields: ReturnType<typeof auctionFieldsFromRecord>
): Auction {
  return {
    id: 'auction-1',
    publicId: 'auction-public-1',
    propertyId: 'property-1',
    sourceListingId: 'listing-1',
    ...fields,
    noticeDate: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z')
  } as unknown as Auction
}

describe('catalogueEffectiveFromRecords', () => {
  it('rebuilds enrichment fields stored on property and auction columns', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    const property = propertyFromRecordFields(propertyFieldsFromRecord(record))
    const auction = auctionFromRecordFields(auctionFieldsFromRecord(record))
    const effective = catalogueEffectiveFromRecords(property, auction)

    expect(effective.property?.address?.locality).toBe('Bommasandra')
    expect(effective.property?.address?.district).toBe('Bengaluru Urban')
    expect(effective.property?.subType).toBe('Flat')
    expect(effective.property?.builtUpArea).toEqual({
      value: '1089.00',
      unit: 'SQ_FT'
    })
    expect(effective.property?.carpetArea).toBeNull()
    expect(effective.property?.latitude).toBe('12.805252')
    expect(effective.property?.isCorner).toBeNull()
    expect(effective.property?.facing).toBe('E')
    expect(effective.property?.rooms).toBe(2)
    expect(effective.property?.amenities).toEqual([
      'Reserved Parking',
      'Kids Play Area'
    ])
    expect(effective.property?.symbolicPossessionOn).toBe('2026-06-18')
    expect(effective.property?.physicalPossessionOn).toBeNull()
    expect(effective.auction?.bankAddress).toBe('LIC BUILDING...')
    expect(effective.auction?.legalAction).toBe('Under SARFAESI')
    expect(effective.auction?.sourceAuctionId).toBeNull()
    expect(effective.auction?.emdStartsAt).toBeNull()
    expect(effective.auction?.auctionStartsAt).toBe('2026-09-10T05:30:00.000Z')
    expect(effective.assetClass).toBe('PROPERTY')
  })

  it('omits legacy facing values that are not in the property-facing enum', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    const property = propertyFromRecordFields(propertyFieldsFromRecord(record))
    property.facing = 'East Facing'
    const effective = catalogueEffectiveFromRecords(
      property,
      auctionFromRecordFields(auctionFieldsFromRecord(record))
    )

    expect(effective.property?.facing).toBeNull()
  })

  it('keeps the operator catalogue header compact', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    const property = propertyFromRecordFields(propertyFieldsFromRecord(record))
    const auction = auctionFromRecordFields(auctionFieldsFromRecord(record))
    const header = buildExistingCatalogueOut({
      property,
      sourceListing: null,
      auction
    })

    expect(header.property).not.toHaveProperty('locality')
    expect(header.property).not.toHaveProperty('subType')
    expect(header.auction).not.toHaveProperty('legalAction')
    expect(header.auction).not.toHaveProperty('sourceAuctionId')
  })

  it('exposes stored locality to review union as a catalogue value', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-enriched-fields')
    )
    const catalogueEffective = catalogueEffectiveFromRecords(
      propertyFromRecordFields(propertyFieldsFromRecord(record)),
      auctionFromRecordFields(auctionFieldsFromRecord(record))
    )

    const { conflicts, fields } = buildUnionFromContributions(
      [
        {
          candidateId: 'candidate-1',
          sourceId: 'source-1',
          sourceCode: 'BAANKNET',
          observedAt: '2026-08-24T11:40:57Z',
          effective: {
            property: {
              ...catalogueEffective.property!,
              address: {
                ...catalogueEffective.property!.address!,
                locality: 'HSR Layout'
              }
            }
          }
        }
      ],
      {},
      catalogueEffective
    )

    const locality = fields.find(
      (field) => field.path === 'property.address.locality'
    )
    expect(locality?.catalogueValue).toBe('Bommasandra')
    expect(locality?.value).toBe('HSR Layout')
    expect(locality?.status).toBe('selected')
    expect(conflicts).toEqual([])
  })
})
