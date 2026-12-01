import type { Prisma, PrismaClient } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { env } from '../../config/env'
import { BadRequestError, ServiceUnavailableError } from '../../http/errors'
import {
  clampLimit,
  decodeCursor,
  pageFromRows,
  type CursorPayload
} from '../../http/pagination'
import { postgresErrorCode } from '../../infra/prismaErrors'
import type {
  ListPublicPropertiesFilters,
  PublicPropertyListItemOut,
  PublicPropertyListOut
} from '../../interfaces/publicProperty.interface'
import {
  applySearchSettings,
  countPublicSearchMatches,
  findPublicSearchPage,
  findPublicSearchRows,
  type PublicSearchHit,
  type PublicSearchOrder
} from '../../dao/publicPropertySearch.dao'
import { PUBLISHABLE_AUCTION_STATUSES } from '../catalogue/auctionVisibility'
import {
  buildPublicSearchOrder,
  buildPublicSearchWhere
} from './publicPropertySearchQuery'
import { toListItem } from './publicPropertyQuery.service'

/** Measured: common place-name typos ("hydrabad", "kotrud", "bengluru") score 0.50-0.58. */
const WORD_SIMILARITY_THRESHOLD = 0.5
const COLLECT_THEN_SORT_MAX_MATCHES = 2_000
/** Matches are counted up to this many; above it the total is reported as capped. */
const MAX_COUNTED_MATCHES = 10_000

/** 57014 is a statement timeout. Class 22 (bad data) can only come from a tampered cursor. */
export function mapSearchError(error: unknown, hasCursor: boolean): unknown {
  const code = postgresErrorCode(error)
  if (code === '57014') {
    return new ServiceUnavailableError(
      'Search is temporarily unavailable',
      'SEARCH_UNAVAILABLE'
    )
  }
  if (hasCursor && code?.startsWith('22')) {
    return new BadRequestError('Invalid cursor', 'INVALID_CURSOR')
  }
  return error
}

async function searchPage(
  db: PrismaClient,
  input: {
    where: Prisma.Sql
    order: PublicSearchOrder
    take: number
    after?: CursorPayload
  }
): Promise<{ matches: number; hits: PublicSearchHit[] }> {
  const statementTimeoutMs = env.PUBLIC_DISCOVERY_SEARCH_TIMEOUT_MS
  try {
    return await db.$transaction(
      async (tx) => {
        await applySearchSettings(tx, {
          statementTimeoutMs,
          wordSimilarityThreshold: WORD_SIMILARITY_THRESHOLD
        })
        const matches = await countPublicSearchMatches(
          tx,
          input.where,
          MAX_COUNTED_MATCHES
        )
        if (matches === 0) {
          return { matches, hits: [] }
        }
        const hits = await findPublicSearchPage(tx, {
          ...input,
          plan:
            matches <= COLLECT_THEN_SORT_MAX_MATCHES
              ? 'collect-then-sort'
              : 'walk-index'
        })
        return { matches, hits }
      },
      { timeout: statementTimeoutMs * 2 + 1_000 }
    )
  } catch (error) {
    throw mapSearchError(error, input.after !== undefined)
  }
}

/**
 * Public property list, served by Postgres.
 * One query picks and orders the page; Prisma loads those rows. A row that stopped being
 * public between the two steps is dropped, so a page can rarely be shorter than `limit`.
 */
export async function listPublicProperties(
  fastify: FastifyInstance,
  filters: ListPublicPropertiesFilters,
  options: { cursor?: string; limit?: number }
): Promise<
  PublicPropertyListOut & {
    totalCapped: boolean
    nextCursor: string | null
    limit: number
  }
> {
  const limit = clampLimit(options.limit)
  const db = fastify.prismaReplica

  const { matches, hits } = await searchPage(db, {
    where: buildPublicSearchWhere(filters, {
      fuzzy: env.PUBLIC_SEARCH_FUZZY,
      now: new Date()
    }),
    order: buildPublicSearchOrder(filters.sort),
    take: limit + 1,
    after: options.cursor ? decodeCursor(options.cursor) : undefined
  })

  const { page, nextCursor } = pageFromRows(hits, limit, (hit) => ({
    sortValue: hit.sortValue,
    id: hit.publicId
  }))
  const rows = await findPublicSearchRows(
    db,
    page,
    PUBLISHABLE_AUCTION_STATUSES
  )
  const byPublicId = new Map(rows.map((row) => [row.publicId, row]))
  const items = (
    await Promise.all(
      page.map((hit) => {
        const row = byPublicId.get(hit.publicId)
        return row ? toListItem(row) : null
      })
    )
  ).filter((item): item is PublicPropertyListItemOut => item !== null)

  return {
    items,
    total: Math.min(matches, MAX_COUNTED_MATCHES),
    totalCapped: matches > MAX_COUNTED_MATCHES,
    limit,
    nextCursor
  }
}
