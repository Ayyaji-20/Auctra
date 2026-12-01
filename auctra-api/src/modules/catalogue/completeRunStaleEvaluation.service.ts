import type { CrawlRun, Prisma } from '@prisma/client'
import type { DbClient } from '../../infra/db'
import { findCrawlRunSourceId } from '../../dao/crawlRun.dao'
import { findCandidateIdentityRowsForRun } from '../../dao/ingestionCandidate.dao'
import {
  findActiveListingsInScope,
  findMarkedStaleListingIds,
  markActiveListingsStale
} from '../../dao/sourceListing.dao'
import { shouldEvaluateStaleOnComplete } from '../ingestion/crawlRunLifecycle'
import { recordAuditEvent } from '../audit/audit.service'
import {
  candidateIdentityKey,
  sourceListingIdentityKey
} from './sourceListingIdentity.service'
import {
  buildActiveListingsInInventoryScopeWhere,
  parseInventoryRunScope
} from './staleListingScope'

async function buildSeenIdentityKeys(
  db: DbClient,
  crawlRunId: string
): Promise<Set<string>> {
  const candidates = await findCandidateIdentityRowsForRun(db, crawlRunId)

  const seen = new Set<string>()
  for (const candidate of candidates) {
    const key = candidateIdentityKey(candidate)
    if (key) {
      seen.add(key)
    }
  }
  return seen
}

async function recordListingStaleAudit(
  tx: DbClient,
  input: {
    listing: {
      id: string
      sourceRecordId: string | null
      fallbackIdentityHash: string | null
    }
    runId: string
    scraperId: string
    scope: ReturnType<typeof parseInventoryRunScope>
  }
): Promise<void> {
  await recordAuditEvent(tx as Prisma.TransactionClient, {
    actorType: 'SCRAPER',
    actorScraperId: input.scraperId,
    action: 'SOURCE_LISTING_MARKED_STALE',
    targetType: 'source_listing',
    targetId: input.listing.id,
    requestId: `stale-eval:${input.runId}`,
    beforeData: {
      status: 'ACTIVE',
      sourceRecordId: input.listing.sourceRecordId,
      fallbackIdentityHash: input.listing.fallbackIdentityHash
    },
    afterData: {
      status: 'STALE_CANDIDATE',
      staleSinceRunId: input.runId,
      crawlRunId: input.runId,
      scope: input.scope
    }
  })
}

export type EvaluateStaleListingsResult = {
  markedStaleCount: number
  markedListingIds: string[]
}

export type StaleEvaluationRun = {
  id: string
  scope: unknown
  runMode: CrawlRun['runMode']
  isComplete: boolean
  discoveredCount?: number | null
}

export async function evaluateStaleListingsForCompleteRun(
  tx: DbClient,
  input: {
    run: StaleEvaluationRun
    scraperId: string
  }
): Promise<EvaluateStaleListingsResult> {
  if (!shouldEvaluateStaleOnComplete(input.run)) {
    return { markedStaleCount: 0, markedListingIds: [] }
  }

  const runRow = await findCrawlRunSourceId(tx, input.run.id)

  const scope = parseInventoryRunScope(input.run.scope)
  const seenKeys = await buildSeenIdentityKeys(tx, input.run.id)

  const activeListings = await findActiveListingsInScope(
    tx,
    buildActiveListingsInInventoryScopeWhere(runRow.sourceId, scope)
  )

  const markedListingIds: string[] = []
  const listingsToMark: Array<{
    id: string
    sourceRecordId: string | null
    fallbackIdentityHash: string | null
  }> = []

  for (const listing of activeListings) {
    const identityKey = sourceListingIdentityKey(listing)
    if (!identityKey || seenKeys.has(identityKey)) {
      continue
    }
    listingsToMark.push(listing)
  }

  if (listingsToMark.length > 0) {
    const listingIds = listingsToMark.map((listing) => listing.id)
    const updated = await markActiveListingsStale(tx, listingIds, input.run.id)

    if (updated.count > 0) {
      const markedIds = new Set(
        (await findMarkedStaleListingIds(tx, listingIds, input.run.id)).map(
          (row) => row.id
        )
      )

      for (const listing of listingsToMark) {
        if (!markedIds.has(listing.id)) {
          continue
        }
        await recordListingStaleAudit(tx, {
          listing,
          runId: input.run.id,
          scraperId: input.scraperId,
          scope
        })
        markedListingIds.push(listing.id)
      }
    }
  }

  return {
    markedStaleCount: markedListingIds.length,
    markedListingIds
  }
}
