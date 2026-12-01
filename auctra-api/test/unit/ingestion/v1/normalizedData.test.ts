import { describe, expect, it } from 'vitest'
import {
  buildNormalizedDataFromRecord,
  ingestionRecordSchema
} from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixtureById } from './helpers'

describe('ingestion normalized data builder', () => {
  it('includes all contract payload fields not stored as candidate columns', () => {
    const record = loadFixtureById('record.valid-baanknet-stable-id')
    const parsed = ingestionRecordSchema.parse(record)
    const normalized = buildNormalizedDataFromRecord(parsed)

    expect(normalized).toEqual({
      identity: parsed.identity,
      hashes: parsed.hashes,
      assetClass: 'PROPERTY',
      property: parsed.property,
      auction: parsed.auction,
      documents: parsed.documents,
      sourcePropertyId: parsed.sourcePropertyId
    })
    expect(normalized).toHaveProperty('documents')
    expect(normalized).toHaveProperty('sourcePropertyId')
  })

  it('preserves documents array from batch fixtures', () => {
    const batch = loadFixtureById('batch.valid-single-record') as {
      records: unknown[]
    }
    const record = ingestionRecordSchema.parse(batch.records[0])
    const normalized = buildNormalizedDataFromRecord(record)

    expect(Array.isArray(normalized.documents)).toBe(true)
    expect(normalized.documents).toEqual(record.documents)
  })

  it('defaults omitted assetClass to PROPERTY and keeps an explicit value', () => {
    const omitted = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-baanknet-stable-id')
    )
    expect(buildNormalizedDataFromRecord(omitted).assetClass).toBe('PROPERTY')

    const vehicle = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-asset-class-vehicle')
    )
    const normalized = buildNormalizedDataFromRecord(vehicle)
    expect(normalized.assetClass).toBe('VEHICLE')
    expect(normalized.property.subType).toBe('Others')
  })
})
