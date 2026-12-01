import { describe, expect, it } from 'vitest'
import { UnprocessableEntityError } from '../../../src/http/errors'
import {
  assertRecordMaterializable,
  collectMaterializationIssues
} from '../../../src/modules/catalogue/catalogueCompleteness'
import { ingestionRecordSchema } from '../../../src/modules/ingestion/contracts/v1'
import { loadFixtureById } from '../ingestion/v1/helpers'

describe('catalogue completeness for approval', () => {
  it('reports missing catalogue fields on a sparse record', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-sparse-fields')
    )
    expect(
      collectMaterializationIssues(record).map((issue) => issue.path)
    ).toEqual([
      'property.propertyType',
      'property.address.line1',
      'property.address.city',
      'property.address.state',
      'auction.reservePrice',
      'auction.status',
      'auction.auctionStartsAt'
    ])
  })

  it('treats blank strings as missing catalogue fields', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-baanknet-stable-id')
    )
    record.property.address = {
      line1: '   ',
      city: '',
      state: ' ',
      country: 'IN'
    }
    record.auction.reservePrice = { amount: '  ', currency: 'INR' }
    record.auction.status = undefined
    record.auction.auctionStartsAt = '   '

    expect(
      collectMaterializationIssues(record).map((issue) => issue.path)
    ).toEqual([
      'property.address.line1',
      'property.address.city',
      'property.address.state',
      'auction.reservePrice',
      'auction.status',
      'auction.auctionStartsAt'
    ])
  })

  it('does not report issues for a complete record', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-baanknet-stable-id')
    )
    expect(collectMaterializationIssues(record)).toEqual([])
  })

  it('throws CANDIDATE_NOT_MATERIALIZABLE for sparse records', () => {
    const record = ingestionRecordSchema.parse(
      loadFixtureById('record.valid-sparse-fields')
    )
    expect(() => assertRecordMaterializable(record)).toThrow(
      UnprocessableEntityError
    )
    try {
      assertRecordMaterializable(record)
    } catch (error) {
      expect(error).toMatchObject({
        statusCode: 422,
        code: 'CANDIDATE_NOT_MATERIALIZABLE'
      })
    }
  })
})
