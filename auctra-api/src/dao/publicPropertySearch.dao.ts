import { Prisma, type AuctionStatus } from '@prisma/client'
import type { DbClient } from '../infra/db'
import {
  publicPropertyListSelect,
  type PublicPropertyListRow
} from './property.dao'

/**
 * The only raw SQL in the codebase: Prisma's query API cannot express text search, trigram
 * matching, keyset paging over expressions or SET LOCAL. Every value is a bound parameter;
 * the WHERE and ORDER fragments are built in modules/discovery/publicPropertySearchQuery.ts.
 */

export type PublicSearchOrder = {
  key: Prisma.Sql
  direction: Prisma.Sql
  after: Prisma.Sql
  valueType: Prisma.Sql
}

export type PublicSearchHit = {
  publicId: string
  currentAuctionId: string
  sortValue: string
}

/**
 * walk-index follows the sort index and stops after `take` matches (best for common matches).
 * collect-then-sort gathers all matches first (best for rare matches, which would otherwise
 * make walk-index read the whole index).
 */
export type PublicSearchPlan = 'walk-index' | 'collect-then-sort'

export async function applySearchSettings(
  db: DbClient,
  settings: { statementTimeoutMs: number; wordSimilarityThreshold: number }
): Promise<void> {
  await db.$queryRaw`SELECT
    set_config('statement_timeout', ${String(settings.statementTimeoutMs)}, true),
    set_config('pg_trgm.word_similarity_threshold', ${String(settings.wordSimilarityThreshold)}, true)`
}

export async function countPublicSearchMatches(
  db: DbClient,
  where: Prisma.Sql,
  cap: number
): Promise<number> {
  const rows = await db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count
    FROM (SELECT 1 FROM properties p WHERE ${where} LIMIT ${cap + 1}) matches`
  return rows[0]?.count ?? 0
}

export async function findPublicSearchPage(
  db: DbClient,
  input: {
    where: Prisma.Sql
    order: PublicSearchOrder
    take: number
    after?: { sortValue: string; id: string }
    plan: PublicSearchPlan
  }
): Promise<PublicSearchHit[]> {
  const { key, direction, after, valueType } = input.order
  const keyset = input.after
    ? Prisma.sql`AND (${key}, p.public_id) ${after} (CAST(${input.after.sortValue} AS ${valueType}), CAST(${input.after.id} AS uuid))`
    : Prisma.empty

  if (input.plan === 'collect-then-sort') {
    return db.$queryRaw<PublicSearchHit[]>`
      WITH matches AS MATERIALIZED (
        SELECT p.public_id, p.current_auction_id, ${key} AS sort_key
        FROM properties p
        WHERE ${input.where} ${keyset}
      )
      SELECT public_id::text AS "publicId", current_auction_id::text AS "currentAuctionId", sort_key::text AS "sortValue"
      FROM matches
      ORDER BY sort_key ${direction}, public_id ${direction}
      LIMIT ${input.take}`
  }

  return db.$queryRaw<PublicSearchHit[]>`
    SELECT p.public_id::text AS "publicId", p.current_auction_id::text AS "currentAuctionId", (${key})::text AS "sortValue"
    FROM properties p
    WHERE ${input.where} ${keyset}
    ORDER BY ${key} ${direction}, p.public_id ${direction}
    LIMIT ${input.take}`
}

/** Loads only the auction the search sorted by, so each card shows that auction. */
export async function findPublicSearchRows(
  db: DbClient,
  hits: PublicSearchHit[],
  auctionStatuses: readonly AuctionStatus[]
): Promise<PublicPropertyListRow[]> {
  if (hits.length === 0) {
    return []
  }
  const select = publicPropertyListSelect(auctionStatuses)
  return db.property.findMany({
    where: {
      publicId: { in: hits.map((hit) => hit.publicId) },
      status: 'ACTIVE'
    },
    select: {
      ...select,
      auctions: {
        ...select.auctions,
        where: {
          id: { in: hits.map((hit) => hit.currentAuctionId) },
          status: { in: [...auctionStatuses] }
        }
      }
    }
  })
}
