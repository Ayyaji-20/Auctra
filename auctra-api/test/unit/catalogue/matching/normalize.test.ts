import { describe, expect, it } from 'vitest'
import {
  areaInSqFt,
  canonicalCity,
  canonicalState,
  extractAddressNumbers,
  normalizeAddressLine,
  normalizePartyName,
  normalizeText
} from '../../../../src/modules/catalogue/matching/normalize'

describe('normalizeText', () => {
  it.each([
    ['MG Road, Indiranagar', 'mg road indiranagar'],
    ['MG Road , Indiranagar', 'mg road indiranagar'],
    ['M.G. Road - Indiranagar', 'mg road indiranagar'],
    ['M.G.Road', 'mg road'],
    ['  Shop   No.12 ', 'shop no 12'],
    ['A & B', 'a and b'],
    ['फ्लैट १२, शिवाजी नगर', 'फ्लैट 12 शिवाजी नगर'],
    [null, ''],
    [undefined, '']
  ])('%j → %j', (input, expected) => {
    expect(normalizeText(input)).toBe(expected)
  })
})

describe('normalizeAddressLine', () => {
  it('expands abbreviations and drops "no"', () => {
    expect(normalizeAddressLine('Flat No. 302, Sai Apts, Nr. MG Rd')).toBe(
      'flat 302 sai apartments near mg road'
    )
    expect(normalizeAddressLine('Flat 302, Sai Apartments, near MG Road')).toBe(
      'flat 302 sai apartments near mg road'
    )
  })
})

describe('canonicalCity / canonicalState', () => {
  it.each([
    ['Bangalore', 'bengaluru'],
    ['BENGALURU ', 'bengaluru'],
    ['Bombay', 'mumbai'],
    ['Gurgaon', 'gurugram'],
    ['Navi Mumbai', 'navi mumbai'],
    ['Unknownpur', 'unknownpur']
  ])('city %j → %j', (input, expected) => {
    expect(canonicalCity(input)).toBe(expected)
  })

  it.each([
    ['KA', 'karnataka'],
    ['Karnataka', 'karnataka'],
    ['MH', 'maharashtra'],
    ['Orissa', 'odisha'],
    ['Jammu & Kashmir', 'jammu and kashmir'],
    ['NCT of Delhi', 'delhi'],
    ['TS', 'telangana']
  ])('state %j → %j', (input, expected) => {
    expect(canonicalState(input)).toBe(expected)
  })
})

describe('normalizePartyName', () => {
  it.each([
    ['M/s. ABC Traders Pvt. Ltd.', 'abc traders private limited'],
    ['ABC Traders Private Limited', 'abc traders private limited'],
    ['Shri Ramesh Kumar S/o Suresh Kumar', 'ramesh kumar suresh kumar'],
    ['Mrs. Sunita Devi W/O Late Ram Prasad', 'sunita devi ram prasad'],
    ['Mr. R.K. Sharma', 'rk sharma'],
    [null, '']
  ])('%j → %j', (input, expected) => {
    expect(normalizePartyName(input)).toBe(expected)
  })
})

describe('extractAddressNumbers', () => {
  const numbers = (value: string | null) => [...extractAddressNumbers(value)]

  it.each([
    ['Flat 302, Plot 12/A', ['302', '12a']],
    ['Flat No.302, Plot No. 12-A', ['302', '12a']],
    ['Plot 12 A', ['12']],
    ['Survey No. 45/2, Hissa 3', ['45/2', '3']],
    ['House 012', ['12']],
    ['2nd Cross, 3rd Main, 1st Floor', []],
    ['Plot 7, Bengaluru 560038', ['7']],
    ['Call 9876543210', []],
    ['प्लॉट १२', ['12']],
    [null, []]
  ])('%j → %j', (input, expected) => {
    expect(numbers(input)).toEqual(expected)
  })

  it('keeps plot 1 and plot 12 apart', () => {
    expect(numbers('Plot 1')).toEqual(['1'])
    expect(numbers('Plot 12')).toEqual(['12'])
  })
})

describe('areaInSqFt', () => {
  it('converts every fixed-size unit to square feet', () => {
    expect(areaInSqFt('1000', 'SQ_FT')).toBe(1000)
    expect(areaInSqFt(100, 'SQ_M')).toBeCloseTo(1076.39, 2)
    expect(areaInSqFt('200', 'SQ_YARD')).toBe(1800)
    expect(areaInSqFt('1', 'ACRE')).toBe(43_560)
    expect(areaInSqFt('1', 'HECTARE')).toBeCloseTo(107_639.1, 1)
  })

  it('returns null when the value or unit is unusable', () => {
    expect(areaInSqFt(null, 'SQ_FT')).toBeNull()
    expect(areaInSqFt('100', null)).toBeNull()
    expect(areaInSqFt('abc', 'SQ_FT')).toBeNull()
    expect(areaInSqFt('0', 'SQ_FT')).toBeNull()
  })

  it('does not compare regional units, whose size varies by state', () => {
    for (const unit of [
      'CENT',
      'DECIMAL',
      'GUNTHA',
      'KANAL',
      'MARLA',
      'BIGHA'
    ] as const) {
      expect(areaInSqFt('10', unit)).toBeNull()
    }
  })
})
