import type { PrismaClient } from '@prisma/client'
import type { Client } from '@elastic/elasticsearch'
import {
  bulkDeleteDocuments,
  forEachIndexedIdPage
} from '../../../../infra/search'

import { buildReviewCaseSearchDocumentsForIds } from './reviewCaseSearchSync'
import {
  findExistingReviewCaseIds,
  findReviewCaseIdsPage
} from '../../../../dao/reviewCase.dao'

const DEFAULT_REINDEX_BATCH_SIZE = 100

export type ReindexReviewCasesOptions = {
  dryRun?: boolean

  limit?: number

  targetIndex: string
}

export type ReindexReviewCasesResult = {
  dryRun: boolean
  scanned: number
  indexed: number
  failed: number
  batches: number
  targetIndex: string
  deleted?: number
  deleteFailed?: number
}

function validateLimit(limit: number | undefined): number | undefined {
  if (limit == null) {
    return undefined
  }

  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error('limit must be a non-negative integer')
  }

  return limit
}

/**
 * Rebuilds the Elasticsearch review-case search index from PostgreSQL.
 *
 * PostgreSQL is the source of truth.
 *
 * This function:
 * - reads PostgreSQL in bounded batches;
 * - builds documents in batches;
 * - writes documents to Elasticsearch using _bulk;
 * - never loads all PostgreSQL ids into memory;
 * - never loads all Elasticsearch ids into memory;
 * - does not perform leftover cleanup;
 * - does not use the review-case read path;
 * - does not switch the alias.
 *
 * Alias switching should happen only after a COMPLETE successful reindex
 * into a new concrete index has been validated.
 */
export async function reindexAllReviewCases(
  prisma: PrismaClient,
  client: Client,
  options: ReindexReviewCasesOptions
): Promise<ReindexReviewCasesResult> {
  const limit = validateLimit(options.limit)

  if (!options.targetIndex) {
    throw new Error('targetIndex is required')
  }

  const result: ReindexReviewCasesResult = {
    dryRun: Boolean(options.dryRun),
    scanned: 0,
    indexed: 0,
    failed: 0,
    batches: 0,
    targetIndex: options.targetIndex
  }

  let afterId: string | undefined
  let remaining = limit

  for (;;) {
    const batchSize =
      remaining == null
        ? DEFAULT_REINDEX_BATCH_SIZE
        : Math.min(DEFAULT_REINDEX_BATCH_SIZE, remaining)

    if (batchSize <= 0) {
      break
    }

    /*
     * IMPORTANT:
     * Do not first load every review-case id.
     *
     * This query is the pagination itself.
     */
    const pageIds = await findReviewCaseIdsPage(prisma, afterId, batchSize)

    if (pageIds.length === 0) {
      break
    }

    result.batches += 1
    result.scanned += pageIds.length

    const ids = pageIds

    /*
     * Move the cursor forward before doing ES work.
     * If ES fails, the function throws and the command exits non-zero,
     * so we never silently skip this batch.
     */
    afterId = pageIds[pageIds.length - 1]

    if (!options.dryRun) {
      const documents = await buildReviewCaseSearchDocumentsForIds(prisma, ids)

      const operations = documents.flatMap((document) => [
        {
          index: {
            _index: options.targetIndex,
            _id: document.reviewCaseId
          }
        },
        document
      ])

      const response = await client.bulk({
        refresh: false,
        operations
      })

      const failures: string[] = []

      for (let index = 0; index < response.items.length; index += 1) {
        const item = response.items[index]

        if (!item?.index) {
          failures.push(`bulk item ${index}: missing index result`)
          continue
        }

        const status = item.index.status

        if (status >= 200 && status < 300) {
          result.indexed += 1
          continue
        }

        const reviewCaseId =
          documents[Math.floor(index / 2)]?.reviewCaseId ?? 'unknown'

        failures.push(
          `${reviewCaseId}: ${
            item.index.error?.reason ??
            `Elasticsearch returned status ${status}`
          }`
        )
      }

      if (failures.length > 0) {
        result.failed += failures.length

        const preview = failures.slice(0, 20).join('\n')

        throw new Error(
          `Elasticsearch bulk indexing failed for ${failures.length} document(s):\n${preview}`
        )
      }
    }

    if (remaining != null) {
      remaining -= pageIds.length
    }
  }

  // Handle leftover deletions
  let deletedLeftovers = 0
  let deleteFailures = 0

  if (!options.limit) {
    const targetIndex = options.targetIndex
    await forEachIndexedIdPage(client, targetIndex, 1000, async (ids) => {
      const existingIds = await findExistingReviewCaseIds(prisma, ids)
      const leftovers = ids.filter((id) => !existingIds.has(id))
      if (options.dryRun) {
        deletedLeftovers += leftovers.length
        return
      }
      const removed = await bulkDeleteDocuments(
        client,
        targetIndex,
        leftovers,
        false
      )
      deletedLeftovers += removed.success
      deleteFailures += removed.failed
    })
  }

  /*
   * Refresh only once after the complete reindex.
   * Do not refresh every batch.
   */
  if (!options.dryRun) {
    await client.indices.refresh({
      index: options.targetIndex
    })
  }

  return {
    ...result,
    deleted: deletedLeftovers,
    deleteFailed: deleteFailures
  }
}
