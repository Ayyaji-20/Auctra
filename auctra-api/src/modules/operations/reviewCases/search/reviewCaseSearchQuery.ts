import type { estypes } from '@elastic/elasticsearch'
import { decodeCursor } from '../../../../http/pagination'
import type { ListReviewCasesFilters } from '../../../../interfaces/reviewCase.interface'

export function buildReviewCaseSearchBody(
  filters: ListReviewCasesFilters,
  pagination: { cursor?: string; limit: number }
): {
  query: estypes.QueryDslQueryContainer
  sort: estypes.Sort
  search_after?: estypes.SortResults
} {
  const must: estypes.QueryDslQueryContainer[] = []
  const filter: estypes.QueryDslQueryContainer[] = []

  if (filters.view !== 'submitted-for-approval') {
    const status =
      filters.inbox === 'approval' ? 'OPEN' : (filters.status ?? 'OPEN')
    filter.push({ term: { status } })
  }

  if (filters.caseType) {
    filter.push({ term: { caseType: filters.caseType } })
  }
  if (filters.sourceId) {
    filter.push({ term: { sourceId: filters.sourceId } })
  }
  if (filters.bankName) {
    const needle = filters.bankName.trim()
    filter.push({
      wildcard: {
        'bankName.keyword': {
          value: `*${needle}*`,
          case_insensitive: true
        }
      }
    })
  }
  if (filters.city?.trim()) {
    filter.push({
      term: {
        city: {
          value: filters.city.trim(),
          case_insensitive: true
        }
      }
    })
  }
  if (filters.propertyType?.trim()) {
    filter.push({
      term: {
        propertyType: filters.propertyType.trim()
      }
    })
  }
  if (filters.hasBlockingIssues === true) {
    filter.push({ term: { hasBlockingIssues: true } })
  } else if (filters.hasBlockingIssues === false) {
    filter.push({ term: { hasBlockingIssues: false } })
  }
  if (filters.hasWarnings === true) {
    filter.push({ term: { hasWarnings: true } })
  } else if (filters.hasWarnings === false) {
    filter.push({ term: { hasWarnings: false } })
  }
  if (filters.hasPossibleDuplicate === true) {
    filter.push({ term: { hasPossibleDuplicate: true } })
  } else if (filters.hasPossibleDuplicate === false) {
    filter.push({ term: { hasPossibleDuplicate: false } })
  }
  if (filters.hasCanonicalProperty === true) {
    filter.push({ term: { hasCanonicalProperty: true } })
  } else if (filters.hasCanonicalProperty === false) {
    filter.push({ term: { hasCanonicalProperty: false } })
  }
  if (filters.hasRequestedChanges === true) {
    filter.push({ term: { hasRequestedChanges: true } })
  } else if (filters.hasRequestedChanges === false) {
    filter.push({ term: { hasRequestedChanges: false } })
  }
  if (filters.hasApprovalSteps === true) {
    filter.push({ term: { hasApprovalSteps: true } })
  } else if (filters.hasApprovalSteps === false) {
    filter.push({ term: { hasApprovalSteps: false } })
  }
  if (filters.auctionWithinDays != null) {
    const until = new Date()
    until.setUTCDate(until.getUTCDate() + filters.auctionWithinDays)
    filter.push({
      range: {
        auctionStartsAt: {
          gte: 'now',
          lte: until.toISOString()
        }
      }
    })
  }
  if (filters.q?.trim()) {
    const qTrim = filters.q.trim()
    must.push({
      bool: {
        should: [
          {
            term: {
              reviewReference: {
                value: qTrim.toUpperCase()
              }
            }
          },
          {
            wildcard: {
              reviewReference: {
                value: `*${qTrim.toUpperCase()}*`
              }
            }
          },
          {
            multi_match: {
              query: qTrim,
              fields: [
                'searchText',
                'reviewReference',
                'reviewSubjectKey',
                'bankName',
                'city'
              ],
              operator: 'and'
            }
          }
        ],
        minimum_should_match: 1
      }
    })
  }
  if (filters.view === 'my-drafts' || filters.savedBy === 'me') {
    if (filters.actorUserId) {
      filter.push({ term: { lastCorrectedByUserId: filters.actorUserId } })
    } else {
      filter.push({ term: { lastCorrectedByUserId: '__none__' } })
    }
  }
  if (filters.view === 'submitted-for-approval') {
    must.push({
      bool: {
        should: [
          {
            bool: {
              filter: [
                { term: { status: 'OPEN' } },
                { term: { primaryCandidateStatus: 'PENDING_APPROVAL' } }
              ]
            }
          },
          { term: { status: 'APPROVED' } },
          {
            bool: {
              filter: [
                { term: { status: 'REJECTED' } },
                { term: { hasApprovalSteps: true } }
              ]
            }
          }
        ]
      }
    })
  }
  if (filters.primaryCandidateStatus) {
    filter.push({
      term: { primaryCandidateStatus: filters.primaryCandidateStatus }
    })
    if (filters.primaryCandidateStatus === 'PENDING_APPROVAL') {
      // Missing field counts as not waiting, so older documents stay in the queue.
      filter.push({
        bool: { must_not: [{ term: { awaitingPublish: true } }] }
      })
    }
  }
  if (filters.inbox === 'approval') {
    if (filters.isSuperAdmin) {
      filter.push({
        exists: { field: 'pendingGroupIds' }
      })
    } else if ((filters.actorGroupIds ?? []).length > 0) {
      const actorGroupIds = filters.actorGroupIds ?? []
      filter.push({
        terms: { pendingGroupIds: actorGroupIds }
      })
    } else {
      filter.push({ term: { pendingGroupIds: '__none__' } })
    }
  }

  const sort: estypes.Sort =
    filters.sort === 'auctionStartsAt'
      ? [
          { auctionStartsAt: { order: 'asc', missing: '_last' } },
          { reviewCaseId: { order: 'asc' } }
        ]
      : [{ openedAt: { order: 'desc' } }, { reviewCaseId: { order: 'desc' } }]

  const body: {
    query: estypes.QueryDslQueryContainer
    sort: estypes.Sort
    search_after?: estypes.SortResults
  } = {
    query: {
      bool: {
        ...(must.length > 0 ? { must } : { must: [{ match_all: {} }] }),
        filter
      }
    },
    sort
  }

  if (pagination.cursor) {
    const cursor = decodeCursor(pagination.cursor)
    const sortValue =
      filters.sort === 'auctionStartsAt' && /^\d+$/.test(cursor.sortValue)
        ? Number(cursor.sortValue)
        : cursor.sortValue
    body.search_after = [sortValue, cursor.id]
  }

  return body
}
