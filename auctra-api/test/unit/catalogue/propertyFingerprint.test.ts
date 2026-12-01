import { describe, expect, it } from 'vitest'
import {
  classifyPropertyHint,
  computePropertyFingerprint
} from '../../../src/modules/catalogue/propertyFingerprint.service'

describe('propertyFingerprint', () => {
  it('produces a stable 64-char hex fingerprint', () => {
    const input = {
      propertyType: 'RESIDENTIAL',
      address: {
        line1: '12 MG Road',
        city: 'Bengaluru',
        state: 'KA',
        postalCode: '560001',
        country: 'IN'
      }
    }

    const first = computePropertyFingerprint(input)
    const second = computePropertyFingerprint(input)

    expect(first).toBe(second)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
  })

  it('treats Bangalore and Bengaluru as the same address and ignores postal code and type', () => {
    const bangalore = computePropertyFingerprint({
      propertyType: 'RESIDENTIAL',
      address: {
        line1: '12, MG Road!',
        city: 'Bangalore',
        state: 'KA',
        postalCode: '560001',
        country: 'IN'
      }
    })
    const bengaluru = computePropertyFingerprint({
      propertyType: 'COMMERCIAL',
      address: {
        line1: '12 mg road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560002',
        country: 'US'
      }
    })

    expect(bangalore).toBe(bengaluru)
    expect(bangalore).toMatch(/^[a-f0-9]{64}$/)
  })

  it('returns no key when the line is too short or has neither a digit nor a real word', () => {
    expect(
      computePropertyFingerprint({
        address: { line1: 'Plot 1', city: 'Bengaluru', state: 'KA' }
      })
    ).toBeNull()
    expect(
      computePropertyFingerprint({
        address: { line1: 'aa bb cc', city: 'Bengaluru', state: 'KA' }
      })
    ).toBeNull()
  })

  it('drops a blocked exact key and keeps a likely comparison', () => {
    expect(
      classifyPropertyHint('abc', 'abc', {
        decision: 'BLOCKED',
        score: 0.9,
        reasons: [],
        blockedBy: ['different borrower']
      })
    ).toBeNull()
    expect(
      classifyPropertyHint('abc', 'def', {
        decision: 'LIKELY',
        score: 0.8,
        reasons: ['same address line'],
        blockedBy: []
      })
    ).toEqual({
      matchType: 'LIKELY',
      score: 0.8,
      reasons: ['same address line']
    })
  })
})
