import { describe, expect, it } from 'vitest'
import {
  canonicalizePublicPropertyQuery,
  parseRadiusKmInput,
  resolveAliasedNumber
} from '../../../src/schemas/publicPropertyQueryAliases'

describe('public property query aliases', () => {
  it('parses numeric and km radius strings', () => {
    expect(parseRadiusKmInput(2)).toBe(2)
    expect(parseRadiusKmInput('2')).toBe(2)
    expect(parseRadiusKmInput('2km')).toBe(2)
    expect(parseRadiusKmInput('2 km')).toBe(2)
    expect(parseRadiusKmInput('2KM')).toBe(2)
    expect(parseRadiusKmInput('2mi')).toBeNaN()
    expect(parseRadiusKmInput(undefined)).toBeUndefined()
  })

  it('detects alias conflicts', () => {
    expect(resolveAliasedNumber(10, undefined)).toEqual({
      value: 10,
      conflict: false
    })
    expect(resolveAliasedNumber(undefined, 10)).toEqual({
      value: 10,
      conflict: false
    })
    expect(resolveAliasedNumber(10, 10)).toEqual({
      value: 10,
      conflict: false
    })
    expect(resolveAliasedNumber(10, 20)).toEqual({
      value: 10,
      conflict: true
    })
  })

  it('canonicalizes aliases onto reserve price and radiusKm', () => {
    expect(
      canonicalizePublicPropertyQuery({
        minPrice: 1,
        maxPrice: 5,
        radius: '2km'
      })
    ).toEqual({
      reservePriceMin: 1,
      reservePriceMax: 5,
      radiusKm: 2
    })
  })
})
