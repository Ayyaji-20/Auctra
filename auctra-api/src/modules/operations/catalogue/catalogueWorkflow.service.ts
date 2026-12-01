import { AuctionStatus } from '@prisma/client'
import type { Client, estypes } from '@elastic/elasticsearch'
import { z } from 'zod'
import {
  workflowBuckets,
  type WorkflowCounts,
  type WorkflowFilters,
  type WorkflowKind
} from '../../../interfaces/catalogueWorkflow.interface'
import { canonicalRequestHash } from '../../../shared/canonicalHash'
import { BadRequestError } from '../../../http/errors'
import { clampLimit } from '../../../http/pagination'
import { searchHitTotal } from '../../../infra/search'
import {
  workflowIndexName,
  type WorkflowAudience,
  type WorkflowIndexDocument
} from './catalogueWorkflowIndex'

export type WorkflowFacets = {
  cities: string[]
  banks: string[]
  propertyTypes: string[]
  platforms: string[]
  statuses: string[]
}

const auctionStatusOptions = Object.values(AuctionStatus)
const FACET_SIZE = 1_000

const facetFields = {
  cities: 'city',
  banks: 'bankName',
  propertyTypes: 'propertyType',
  platforms: 'platform',
  statuses: 'status'
} as const satisfies Record<keyof WorkflowFacets, keyof WorkflowIndexDocument>

/** The page position plus the last row's sort values, so any depth can be paged. */
const pageCursorSchema = z.object({
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  identity: z.string(),
  after: z.array(z.union([z.string(), z.number(), z.null()]))
})
type PageCursor = z.infer<typeof pageCursorSchema>

function encodePageCursor(cursor: PageCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodePageCursor(
  cursor: string | undefined,
  identity: string
): PageCursor | null {
  if (!cursor) return null
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    value = undefined
  }
  const parsed = pageCursorSchema.safeParse(value)
  if (!parsed.success || parsed.data.identity !== identity)
    throw new BadRequestError(
      'Pagination does not match these filters',
      'INVALID_CURSOR'
    )
  return parsed.data
}

function containing(text: string) {
  return `*${text.toLowerCase().replace(/[\\*?]/g, '\\$&')}*`
}

/** The same rules as the rows' text filters: substring, case-insensitive. */
function workflowFilter(
  audience: WorkflowAudience,
  kind: WorkflowKind,
  filters: WorkflowFilters
): estypes.QueryDslQueryContainer[] {
  const clauses: estypes.QueryDslQueryContainer[] = [
    { term: { audience } },
    { term: { kind } }
  ]
  if (filters.q)
    clauses.push({ wildcard: { searchText: { value: containing(filters.q) } } })
  if (filters.city)
    clauses.push({ term: { cityLower: filters.city.toLowerCase() } })
  if (filters.bankName)
    clauses.push({
      wildcard: { bankNameLower: { value: containing(filters.bankName) } }
    })
  if (filters.propertyType)
    clauses.push({ term: { propertyType: filters.propertyType } })
  if (filters.platform) clauses.push({ term: { platform: filters.platform } })
  if (filters.status) clauses.push({ term: { status: filters.status } })
  if (filters.auctionDateFrom)
    clauses.push({ range: { startsAt: { gte: filters.auctionDateFrom } } })
  if (filters.auctionDateTo)
    clauses.push({
      range: { startsDay: { lte: filters.auctionDateTo.slice(0, 10) } }
    })
  return clauses
}

/** Recently updated first, or soonest auction first (undated last). */
function workflowSort(
  kind: WorkflowKind,
  sort: string | undefined
): estypes.SortCombinations[] {
  return sort === 'updatedAt' || (!sort && kind === 'PROPERTY')
    ? [{ updatedAt: { order: 'desc' } }, { id: { order: 'desc' } }]
    : [
        { startsAt: { order: 'asc', missing: '_last' } },
        { id: { order: 'asc' } }
      ]
}

/** Code point order, which is how the database collates these text columns. */
function compareText(left: string, right: string) {
  return left === right ? 0 : left < right ? -1 : 1
}

type TermsAggregation = { buckets: Array<{ key: string; doc_count: number }> }

async function workflowSummary(
  client: Client,
  kind: WorkflowKind,
  filters: WorkflowFilters,
  audience: WorkflowAudience
) {
  const result = await client.search<
    WorkflowIndexDocument,
    Record<string, TermsAggregation>
  >({
    index: workflowIndexName(),
    size: 0,
    track_total_hits: true,
    query: { bool: { filter: workflowFilter(audience, kind, filters) } },
    aggs: {
      buckets: { terms: { field: 'bucket', size: workflowBuckets.length } },
      ...Object.fromEntries(
        Object.entries(facetFields).map(([name, field]) => [
          name,
          { terms: { field, size: FACET_SIZE } }
        ])
      )
    }
  })
  const aggregations = result.aggregations
  const keys = (name: string) =>
    (aggregations?.[name]?.buckets ?? []).map((bucket) => String(bucket.key))
  const counts = Object.fromEntries(
    workflowBuckets.map((bucket) => [bucket, 0])
  ) as WorkflowCounts
  counts.all = searchHitTotal(result.hits.total)
  for (const bucket of aggregations?.buckets?.buckets ?? [])
    counts[bucket.key as keyof WorkflowCounts] = bucket.doc_count
  const facets = Object.fromEntries(
    Object.keys(facetFields).map((name) => [name, keys(name).sort(compareText)])
  ) as WorkflowFacets
  if (kind === 'AUCTION') facets.statuses = [...auctionStatusOptions]
  return { counts, facets }
}

function audienceFor(includeReviews: boolean): WorkflowAudience {
  return includeReviews ? 'reviewers' : 'catalogue'
}

export async function listCatalogueWorkflow(
  client: Client,
  kind: WorkflowKind,
  filters: WorkflowFilters,
  includeReviews: boolean,
  page: { cursor?: string; limit?: number }
) {
  const identity = canonicalRequestHash({ kind, filters, includeReviews }),
    cursor = decodePageCursor(page.cursor, identity),
    offset = cursor?.offset ?? 0,
    limit = clampLimit(page.limit),
    audience = audienceFor(includeReviews)
  const desk = filters.desk && filters.desk !== 'all' ? filters.desk : undefined
  const [summary, hits] = await Promise.all([
    workflowSummary(client, kind, filters, audience),
    limit === 0
      ? Promise.resolve([])
      : client
          .search<WorkflowIndexDocument>({
            index: workflowIndexName(),
            ...(cursor ? { search_after: cursor.after } : {}),
            // One extra row only tells whether a next page exists.
            size: limit + 1,
            track_total_hits: false,
            query: {
              bool: {
                filter: [
                  ...workflowFilter(audience, kind, filters),
                  ...(desk ? [{ term: { bucket: desk } }] : [])
                ]
              }
            },
            sort: workflowSort(kind, filters.sort)
          })
          .then((result) =>
            result.hits.hits.flatMap((hit) =>
              hit._source
                ? [{ row: hit._source.row, sort: hit.sort ?? [] }]
                : []
            )
          )
  ])
  return {
    items: hits.slice(0, limit).map((hit) => hit.row),
    offset,
    total: desk ? summary.counts[desk] : summary.counts.all,
    limit,
    nextCursor:
      limit > 0 && hits.length > limit
        ? encodePageCursor({
            offset: offset + limit,
            identity,
            after: hits[limit - 1]!.sort as PageCursor['after']
          })
        : null,
    facets: summary.facets
  }
}

export async function getCatalogueWorkflowSummary(
  client: Client,
  kind: WorkflowKind,
  filters: WorkflowFilters,
  includeReviews: boolean
) {
  return workflowSummary(client, kind, filters, audienceFor(includeReviews))
}
