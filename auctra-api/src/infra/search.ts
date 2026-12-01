import type { Client, estypes } from '@elastic/elasticsearch'

/** Exact counts stop here; beyond it lists show "10,000+". Counting every hit is the slowest part of a search. */
export const TOTAL_HITS_CAP = 10_000

/**
 * User-facing writes wait for the next scheduled refresh (≤1s) instead of forcing
 * one per write; rebuild scripts pass `false` and refresh once at the end.
 */
export type RefreshPolicy = 'wait_for' | false

export function searchTotal(
  total: number | estypes.SearchTotalHits | undefined
): { total: number; totalCapped: boolean } {
  return {
    total: searchHitTotal(total),
    totalCapped: typeof total === 'object' && total.relation === 'gte'
  }
}

export function searchHitTotal(
  total: number | estypes.SearchTotalHits | undefined
): number {
  if (typeof total === 'number') {
    return total
  }
  return total?.value ?? 0
}

/** Elasticsearch decides the order; Postgres supplies the rows. Rows missing from Postgres are dropped. */
export function orderByIds<T extends { id: string }>(
  ids: string[],
  rows: T[]
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return ids.flatMap((id) => {
    const row = byId.get(id)
    return row ? [row] : []
  })
}

/** Shared Elasticsearch helpers used by every index (logs, properties, catalogue, review cases). */

export function isIndexAlreadyExistsError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('meta' in error)) {
    return false
  }
  const meta = (
    error as {
      meta?: { body?: { error?: { type?: string } } }
    }
  ).meta
  return meta?.body?.error?.type === 'resource_already_exists_exception'
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const statusCode = (error as { meta?: { statusCode?: number } }).meta
    ?.statusCode
  return statusCode === 404
}

export async function indexDocument(
  client: Client,
  index: string,
  id: string,
  document: object
): Promise<void> {
  await client.index({ index, id, document, refresh: 'wait_for' })
}

export async function deleteDocumentIfExists(
  client: Client,
  index: string,
  id: string
): Promise<void> {
  try {
    await client.delete({ index, id, refresh: 'wait_for' })
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error
    }
  }
}

export async function getDocumentOrNull<T>(
  client: Client,
  index: string,
  id: string
): Promise<T | null> {
  try {
    const result = await client.get<T>({ index, id })
    return result._source ?? null
  } catch (error) {
    if (isNotFoundError(error)) {
      return null
    }
    throw error
  }
}

export type BulkProjectionCounts = {
  success: number
  failed: number
}

type BulkItem = Partial<
  Record<string, { error?: { type?: string } } | undefined>
>

function bulkErrorType(item: BulkItem): string | undefined {
  return item.index?.error?.type ?? item.delete?.error?.type
}

export async function bulkIndexDocuments<T extends object>(
  client: Client,
  index: string,
  documents: T[],
  idOf: (document: T) => string,
  refresh: RefreshPolicy = 'wait_for'
): Promise<BulkProjectionCounts> {
  if (documents.length === 0) {
    return { success: 0, failed: 0 }
  }
  const operations = documents.flatMap((document) => [
    { index: { _index: index, _id: idOf(document) } },
    document
  ])
  const response = await client.bulk({ refresh, operations })
  const failed = response.items.filter((item) => bulkErrorType(item)).length
  return { success: response.items.length - failed, failed }
}

/** Deleting a document that is already gone counts as success. */
export async function bulkDeleteDocuments(
  client: Client,
  index: string,
  ids: string[],
  refresh: RefreshPolicy = 'wait_for'
): Promise<BulkProjectionCounts> {
  if (ids.length === 0) {
    return { success: 0, failed: 0 }
  }
  const operations = ids.map((id) => ({ delete: { _index: index, _id: id } }))
  const response = await client.bulk({ refresh, operations })
  const failed = response.items.filter((item) => {
    const type = bulkErrorType(item)
    return type && type !== 'document_missing_exception' && type !== 'not_found'
  }).length
  return { success: response.items.length - failed, failed }
}

/**
 * Creates the index, treating "already exists" as success.
 * Create-and-catch (instead of exists-then-create) is safe when several
 * API instances boot at the same time. Returns false when it already existed.
 */
export async function createIndexIfMissing(
  client: Client,
  request: Parameters<Client['indices']['create']>[0]
): Promise<boolean> {
  try {
    await client.indices.create(request)
    return true
  } catch (error) {
    if (!isIndexAlreadyExistsError(error)) {
      throw error
    }
    return false
  }
}

/**
 * Visits every document id in an index, page by page, using a point-in-time
 * snapshot (the replacement for the deprecated scroll API).
 */
export async function forEachIndexedIdPage(
  client: Client,
  index: string,
  pageSize: number,
  visit: (ids: string[]) => Promise<void>
): Promise<void> {
  const pit = await client.openPointInTime({ index, keep_alive: '2m' })
  let pitId = pit.id
  let searchAfter: estypes.SortResults | undefined
  try {
    for (;;) {
      const page = await client.search({
        size: pageSize,
        _source: false,
        track_total_hits: false,
        pit: { id: pitId, keep_alive: '2m' },
        sort: [{ _shard_doc: 'asc' }],
        ...(searchAfter ? { search_after: searchAfter } : {})
      })
      pitId = page.pit_id ?? pitId
      const hits = page.hits.hits
      if (hits.length === 0) {
        return
      }
      await visit(hits.map((hit) => hit._id as string))
      searchAfter = hits[hits.length - 1]!.sort
    }
  } finally {
    await client.closePointInTime({ id: pitId }).catch(() => undefined)
  }
}
