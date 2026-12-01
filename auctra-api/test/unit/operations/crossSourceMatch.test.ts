import { describe, expect, it } from 'vitest'
import {
  groupFingerprintHits,
  hasPossibleDuplicateFromGrouping
} from '../../../src/modules/operations/reviewCases/intake/crossSourceMatch.service'

describe('hasPossibleDuplicateFromGrouping', () => {
  it('is true only when grouping found an exact match', () => {
    expect(hasPossibleDuplicateFromGrouping('one')).toBe(true)
    expect(hasPossibleDuplicateFromGrouping('many')).toBe(true)
    expect(hasPossibleDuplicateFromGrouping('none')).toBe(false)
    expect(hasPossibleDuplicateFromGrouping('skip')).toBe(false)
  })
})

describe('groupFingerprintHits', () => {
  it('creates when nothing matches', () => {
    expect(groupFingerprintHits({ properties: [], openCases: [] }).kind).toBe(
      'none'
    )
  })

  it('joins the open case when one draft house matches', () => {
    const grouped = groupFingerprintHits({
      properties: [],
      openCases: [
        {
          id: 'case-1',
          canonicalPropertyId: null,
          reviewSubjectKey: 'source:a:sr:1'
        }
      ]
    })
    expect(grouped.kind).toBe('one')
    if (grouped.kind === 'one') {
      expect(grouped.house.openCaseId).toBe('case-1')
      expect(grouped.house.propertyId).toBeNull()
    }
  })

  it('points at the catalogue property when it has no open case', () => {
    const grouped = groupFingerprintHits({
      properties: [{ id: 'property-1' }],
      openCases: []
    })
    expect(grouped.kind).toBe('one')
    if (grouped.kind === 'one') {
      expect(grouped.house.propertyId).toBe('property-1')
      expect(grouped.house.openCaseId).toBeNull()
    }
  })

  it('does not group two exact properties', () => {
    expect(
      groupFingerprintHits({
        properties: [{ id: 'property-1' }, { id: 'property-2' }],
        openCases: []
      }).kind
    ).toBe('many')
  })

  it('treats a property and its open case as one house', () => {
    const grouped = groupFingerprintHits({
      properties: [{ id: 'property-1' }],
      openCases: [
        {
          id: 'case-1',
          canonicalPropertyId: 'property-1',
          reviewSubjectKey: 'source:b:sr:2'
        }
      ]
    })
    expect(grouped.kind).toBe('one')
    if (grouped.kind === 'one') {
      expect(grouped.house.propertyId).toBe('property-1')
      expect(grouped.house.openCaseId).toBe('case-1')
    }
  })
})
