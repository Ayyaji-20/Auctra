import type { FastifyInstance } from 'fastify'
import { NotFoundError, SearchUnavailableError } from '../../../http/errors'
import type { DbClient } from '../../../infra/db'
import {
  findReviewCaseDetail,
  findReviewCaseNavigationTarget
} from '../../../dao/reviewCase.dao'
import { findActiveGroupsForUser } from '../../../dao/userGroupMember.dao'
import type { ListReviewCasesQuery } from '../../../schemas/reviewCase'
import { clampLimit, encodeCursor } from '../../../http/pagination'
import { searchTotal } from '../../../infra/search'
import type {
  ListReviewCasesFilters,
  ReviewCaseListFacets,
  ReviewCaseSummaryOut
} from '../../../interfaces/reviewCase.interface'
import type { EffectiveRecord } from '../../../schemas/effectiveRecord'
import {
  buildEnrichedEffective,
  type CandidateContribution
} from './candidateUnion'
import {
  buildContributionsFromCandidates,
  type ReviewCaseContributionCandidate
} from './reviewCaseContributions'
import { parseReviewCaseFieldSelections } from './reviewCaseViewModel.service'
import { reviewCaseSearchIndexName } from './search/reviewCaseSearchIndex'
import { buildReviewCaseSearchBody } from './search/reviewCaseSearchQuery'
import {
  reviewCaseSummaryFromSearchDocument,
  type ReviewCaseSearchDocument
} from './search/reviewCaseSearchDocument'

import type { estypes } from '@elastic/elasticsearch'

export type { ReviewCaseContributionCandidate } from './reviewCaseContributions'
export { buildContributionsFromCandidates } from './reviewCaseContributions'

export type ReviewCaseNavigationOut = {
  current: number | null
  total: number
  previous: { reviewCaseId: string; reviewReference: string } | null
  next: { reviewCaseId: string; reviewReference: string } | null
}

type EsHit = {
  _id: string
  _source?: ReviewCaseSearchDocument
  sort?: Array<string | number>
}

const FACET_SIZE = 1_000

function isElasticsearchUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return true
  }
  const statusCode = (error as { meta?: { statusCode?: number } }).meta
    ?.statusCode
  if (statusCode != null && statusCode < 500 && statusCode !== 429) {
    return false
  }
  return true
}

async function searchReviewCases(
  fastify: FastifyInstance,
  searchBody: ReturnType<typeof buildReviewCaseSearchBody>,
  limit: number
) {
  try {
    return await fastify.elasticsearch.search({
      index: reviewCaseSearchIndexName(),
      size: limit === 0 ? 0 : limit + 1,
      // Operators want the exact queue size; queue-sized counts are cheap for Elasticsearch.
      track_total_hits: true,
      query: searchBody.query,
      sort: searchBody.sort,
      ...(searchBody.search_after
        ? { search_after: searchBody.search_after }
        : {})
    })
  } catch (error) {
    if (isElasticsearchUnavailable(error)) {
      throw new SearchUnavailableError()
    }
    throw error
  }
}

function listFacetStatus(filters: ListReviewCasesFilters): string {
  return filters.inbox === 'approval' ? 'OPEN' : (filters.status ?? 'OPEN')
}

async function loadReviewCaseFacets(
  fastify: FastifyInstance,
  filters: ListReviewCasesFilters
): Promise<ReviewCaseListFacets> {
  const status = listFacetStatus(filters)
  let facetResponse
  try {
    facetResponse = await fastify.elasticsearch.search({
      index: reviewCaseSearchIndexName(),
      size: 0,
      query: { term: { status } },
      aggs: {
        cities: {
          terms: { field: 'city', size: FACET_SIZE, order: { _key: 'asc' } }
        },
        banks: {
          terms: {
            field: 'bankName.keyword',
            size: FACET_SIZE,
            order: { _key: 'asc' }
          }
        },
        sources: {
          terms: {
            field: 'primarySourceCode',
            size: FACET_SIZE,
            order: { _count: 'desc' }
          }
        }
      }
    })
  } catch (error) {
    if (isElasticsearchUnavailable(error)) {
      throw new SearchUnavailableError()
    }
    throw error
  }
  const aggs = facetResponse.aggregations as
    | {
        cities?: { buckets?: Array<{ key?: string }> }
        banks?: { buckets?: Array<{ key?: string }> }
        sources?: { buckets?: Array<{ key?: string; doc_count?: number }> }
      }
    | undefined
  const names = (buckets?: Array<{ key?: string }>) =>
    (buckets ?? [])
      .map((bucket) => bucket.key)
      .filter((key): key is string => typeof key === 'string' && key.length > 0)
  const sourceCounts = (aggs?.sources?.buckets ?? [])
    .map((bucket) => {
      const code = bucket.key
      if (typeof code !== 'string' || !code.length) {
        return null
      }
      return { code, count: bucket.doc_count ?? 0 }
    })
    .filter((row): row is { code: string; count: number } => row != null)
  return {
    cities: names(aggs?.cities?.buckets),
    banks: names(aggs?.banks?.buckets),
    sourceCounts
  }
}

export async function listReviewCases(
  fastify: FastifyInstance,
  filters: ListReviewCasesFilters,
  pagination: { cursor?: string; limit?: number }
): Promise<{
  items: ReviewCaseSummaryOut[]
  total: number
  totalCapped: boolean
  limit: number
  nextCursor: string | null
  facets?: ReviewCaseListFacets
}> {
  const limit = clampLimit(pagination.limit)
  const searchBody = buildReviewCaseSearchBody(filters, {
    cursor: pagination.cursor,
    limit
  })
  const [response, facets] = await Promise.all([
    searchReviewCases(fastify, searchBody, limit),
    filters.includeFacets
      ? loadReviewCaseFacets(fastify, filters)
      : Promise.resolve(undefined)
  ])

  const hits = (response.hits.hits ?? []) as EsHit[]
  const pageHits = hits.slice(0, limit)

  const items = pageHits
    .map((hit) => hit._source)
    .filter((source): source is ReviewCaseSearchDocument => source != null)
    .map((source) => reviewCaseSummaryFromSearchDocument(source))

  const lastHit = pageHits[pageHits.length - 1]
  const nextCursor =
    hits.length > limit && lastHit
      ? encodeCursor({
          sortValue:
            typeof lastHit.sort?.[0] === 'string'
              ? lastHit.sort[0]
              : typeof lastHit.sort?.[0] === 'number'
                ? String(lastHit.sort[0])
                : (lastHit._source?.openedAt ?? lastHit._id),
          id: lastHit._id
        })
      : null

  return {
    items,
    ...searchTotal(response.hits.total),
    limit,
    nextCursor,
    ...(facets ? { facets } : {})
  }
}

function buildContributions(
  candidates: Array<
    ReviewCaseContributionCandidate & {
      status: string
      observationResolution: string | null
    }
  >
): CandidateContribution[] {
  return buildContributionsFromCandidates(candidates)
}

export async function loadReviewCaseOrThrow(
  fastify: FastifyInstance,
  reviewCaseId: string
) {
  return loadReviewCaseWithClient(fastify.prisma, reviewCaseId)
}

export async function loadReviewCaseWithClient(
  db: DbClient,
  reviewCaseId: string
) {
  const reviewCase = await findReviewCaseDetail(db, reviewCaseId)

  if (!reviewCase) {
    throw new NotFoundError('Review case not found', 'REVIEW_CASE_NOT_FOUND')
  }

  return reviewCase
}

export type LoadedReviewCase = Awaited<ReturnType<typeof loadReviewCaseOrThrow>>

export function buildReviewCaseContributions(
  reviewCase: LoadedReviewCase
): CandidateContribution[] {
  return buildContributions(reviewCase.candidates)
}

export function buildMergedEffectiveForCase(
  reviewCase: LoadedReviewCase,
  catalogueEffective: EffectiveRecord | null = null
): EffectiveRecord {
  const contributions = buildReviewCaseContributions(reviewCase)
  const fieldSelections = parseReviewCaseFieldSelections(reviewCase)

  return buildEnrichedEffective(
    contributions,
    fieldSelections,
    catalogueEffective
  )
}

/**
 * Turns the list query into search filters for both the list and prev/next.
 * Facets are list-only, so callers add includeFacets themselves.
 */
export async function resolveReviewCaseFilters(
  fastify: FastifyInstance,
  query: ListReviewCasesQuery,
  actor: { userId: string; isSuperAdmin: boolean }
): Promise<ListReviewCasesFilters> {
  const {
    cursor: _cursor,
    limit: _limit,
    includeFacets: _includeFacets,
    ...queryFilters
  } = query
  const memberships =
    query.inbox === 'approval' && !actor.isSuperAdmin
      ? await findActiveGroupsForUser(fastify.prisma, actor.userId)
      : []
  return {
    ...queryFilters,
    actorGroupIds: memberships.map((row) => row.groupId),
    isSuperAdmin: actor.isSuperAdmin,
    actorUserId: actor.userId
  }
}

export async function getReviewCaseNavigation(
  fastify: FastifyInstance,
  reviewCaseId: string,
  filters: ListReviewCasesFilters
): Promise<ReviewCaseNavigationOut> {
  const target = await findReviewCaseNavigationTarget(
    fastify.prisma,
    reviewCaseId
  )

  if (!target) {
    throw new NotFoundError('Review case not found', 'REVIEW_CASE_NOT_FOUND')
  }

  const searchBody = buildReviewCaseSearchBody(filters, { limit: 1 })

  const index = reviewCaseSearchIndexName()
  const targetOpenedAtIso = target.openedAt.toISOString()
  const beforeQuery: estypes.QueryDslQueryContainer = {
    bool: {
      filter: [
        searchBody.query,
        {
          bool: {
            should: [
              { range: { openedAt: { gt: targetOpenedAtIso } } },
              {
                bool: {
                  filter: [
                    { term: { openedAt: targetOpenedAtIso } },
                    { range: { reviewCaseId: { gt: target.id } } }
                  ]
                }
              }
            ]
          }
        }
      ]
    }
  }
  const neighbour = (hit: { _source?: unknown } | undefined) => {
    const source = hit?._source as ReviewCaseSearchDocument | undefined
    return source
      ? {
          reviewCaseId: source.reviewCaseId,
          reviewReference: source.reviewReference
        }
      : null
  }

  try {
    const [totalRes, beforeRes, prevRes, nextRes] = await Promise.all([
      fastify.elasticsearch.count({ index, query: searchBody.query }),
      fastify.elasticsearch.count({ index, query: beforeQuery }),
      fastify.elasticsearch.search({
        index,
        size: 1,
        _source: ['reviewCaseId', 'reviewReference'],
        query: beforeQuery,
        sort: [
          { openedAt: { order: 'asc' } },
          { reviewCaseId: { order: 'asc' } }
        ]
      }),
      fastify.elasticsearch.search({
        index,
        size: 1,
        _source: ['reviewCaseId', 'reviewReference'],
        query: searchBody.query,
        sort: searchBody.sort,
        search_after: [targetOpenedAtIso, target.id]
      })
    ])
    const total = totalRes.count
    if (total === 0) {
      return { current: null, total: 0, previous: null, next: null }
    }
    const current = Math.min(beforeRes.count + 1, total)
    return {
      current,
      total,
      previous: current > 1 ? neighbour(prevRes.hits.hits[0]) : null,
      next: current < total ? neighbour(nextRes.hits.hits[0]) : null
    }
  } catch (error) {
    if (isElasticsearchUnavailable(error)) {
      throw new SearchUnavailableError()
    }
    throw error
  }
}
