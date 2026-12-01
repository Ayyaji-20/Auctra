import { describe, expect, it } from 'vitest'
import {
  selectionsForWorkspaceCorrections,
  assertWorkspaceSubject
} from '../../../src/modules/operations/reviewCases/approval/workspaceCorrections'
import {
  buildUnionFromContributions,
  buildEnrichedEffective
} from '../../../src/modules/operations/reviewCases/candidateUnion'
import {
  workspaceDetail,
  workspaceSubjects
} from '../../helpers/approvalWorkspace'

describe('scoped workspace corrections', () => {
  it('preserves unrelated choices and literal false and zero values', () => {
    const selections = selectionsForWorkspaceCorrections(
      {
        'auction.bankName': { __choice: 'catalogue' },
        'property.description': 'Reviewed description'
      },
      { property: { title: 'Old' } },
      [
        { path: 'property.title', before: 'Old', after: 'New' },
        { path: 'property.isLoanAvailable', before: null, after: false },
        { path: 'property.rooms', before: null, after: 0 }
      ]
    )
    expect(selections).toEqual({
      'auction.bankName': { __choice: 'catalogue' },
      'property.description': 'Reviewed description',
      'property.title': 'New',
      'property.isLoanAvailable': false,
      'property.rooms': 0
    })
  })

  it('expands an overlapping parent selection while preserving its resolved values', () => {
    const selections = selectionsForWorkspaceCorrections(
      { 'property.address': { __choice: 'catalogue' } },
      {
        property: {
          address: { city: 'Old', line1: 'Reviewed address', country: 'IN' }
        }
      },
      [{ path: 'property.address.city', before: 'Old', after: 'New' }]
    )
    expect(selections).toEqual({
      'property.address.line1': 'Reviewed address',
      'property.address.country': 'IN',
      'property.address.city': 'New'
    })
  })

  it('removes conflicting child selections when explicitly clearing a parent field', () => {
    expect(
      selectionsForWorkspaceCorrections(
        { 'property.area.value': '100', 'property.area.unit': 'SQ_FT' },
        {},
        [{ path: 'property.area', before: {}, after: null }]
      )
    ).toEqual({ 'property.area': null })
  })

  it('does not guess values inside an unresolved parent selection', () => {
    expect(() =>
      selectionsForWorkspaceCorrections(
        { 'property.address': { __choice: 'ignore' } },
        {},
        [{ path: 'property.address.city', before: null, after: 'City' }]
      )
    ).toThrow('unresolved parent')
  })

  it('applies a newly supplied or cleared field even when every source omitted it', () => {
    const contribution = {
      candidateId: 'c',
      sourceId: 's',
      sourceCode: 'SOURCE',
      observedAt: '2026-10-01T00:00:00Z',
      effective: { property: { title: 'House' } }
    }
    const selections = {
      'property.isLoanAvailable': false,
      'property.description': null
    }
    const union = buildUnionFromContributions([contribution], selections)
    expect(union.conflicts).toEqual([])
    expect(
      buildEnrichedEffective([contribution], selections, null).property
    ).toEqual({ title: 'House', isLoanAvailable: false, description: null })
  })

  it('does not fabricate a missing source or catalogue choice', () => {
    expect(
      buildUnionFromContributions([], {
        'property.title': { __choice: 'catalogue' }
      }).fields
    ).toEqual([])
  })

  it('requires matching subject identity, revision, pending state and snapshot hash', () => {
    const subject = workspaceSubjects(workspaceDetail())[0]!
    expect(() =>
      assertWorkspaceSubject(subject, {
        subjectId: subject.id,
        subjectRevision: 1
      })
    ).not.toThrow()
    expect(() =>
      assertWorkspaceSubject(subject, {
        subjectId: subject.id,
        subjectRevision: 2
      })
    ).toThrow('version conflict')
    expect(() =>
      assertWorkspaceSubject(
        { ...subject, status: 'REJECTED' },
        { subjectId: subject.id, subjectRevision: 1 }
      )
    ).toThrow('not pending')
    expect(() =>
      assertWorkspaceSubject(
        { ...subject, contentHash: 'f'.repeat(64) },
        { subjectId: subject.id, subjectRevision: 1 }
      )
    ).toThrow('inconsistent')
    expect(() =>
      assertWorkspaceSubject(undefined, {
        subjectId: null,
        subjectRevision: null
      })
    ).not.toThrow()
  })
})
