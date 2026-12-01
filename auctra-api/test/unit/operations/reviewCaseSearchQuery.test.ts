import { describe, expect, it } from 'vitest'
import { buildReviewCaseSearchBody } from '../../../src/modules/operations/reviewCases/search/reviewCaseSearchQuery'

describe('buildReviewCaseSearchBody', () => {
  it('adds catalogue filter fields to the Elasticsearch query', () => {
    const body = buildReviewCaseSearchBody(
      {
        status: 'REJECTED',
        hasCanonicalProperty: false,
        hasRequestedChanges: true,
        hasApprovalSteps: false,
        primaryCandidateStatus: 'PENDING_APPROVAL'
      },
      { limit: 10 }
    )
    const filters = (body.query as { bool?: { filter?: unknown[] } }).bool
      ?.filter
    expect(filters).toEqual(
      expect.arrayContaining([
        { term: { status: 'REJECTED' } },
        { term: { hasCanonicalProperty: false } },
        { term: { hasRequestedChanges: true } },
        { term: { hasApprovalSteps: false } },
        { term: { primaryCandidateStatus: 'PENDING_APPROVAL' } },
        { bool: { must_not: [{ term: { awaitingPublish: true } }] } }
      ])
    )
  })

  it('normalizes city for case-insensitive exact match', () => {
    const body = buildReviewCaseSearchBody({ city: ' Pune ' }, { limit: 10 })

    const filters = (body.query as { bool?: { filter?: unknown[] } }).bool
      ?.filter

    expect(filters).toContainEqual({
      term: {
        city: {
          value: 'Pune',
          case_insensitive: true
        }
      }
    })
  })
})
