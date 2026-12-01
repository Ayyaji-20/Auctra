import type { Client } from '@elastic/elasticsearch'
import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import { env } from '../../../config/env'
import type { DbClient } from '../../../infra/db'
import {
  findWorkflowGroupInputPage,
  findWorkflowPropertyIdPage,
  findWorkflowProperties,
  findWorkflowReviewCaseGroupInput,
  findWorkflowReviewCases,
  type WorkflowPropertyRecord,
  type WorkflowReviewCaseRecord
} from '../../../dao/catalogueWorkflow.dao'
import { findAuditEventsByTargets } from '../../../dao/auditEvent.dao'
import type {
  CatalogueWorkflowItem,
  CatalogueWorkflowRow
} from '../../../interfaces/catalogueWorkflow.interface'
import {
  bulkDeleteDocuments,
  bulkIndexDocuments,
  createIndexIfMissing
} from '../../../infra/search'
import { isPlainObject } from '../../../shared/objects'
import { selectCurrentAuction } from '../../catalogue/auctionVisibility'
import { buildWorkflowRecords } from './catalogueWorkflowRecords'

/**
 * operations_catalogue_workflow holds the finished workflow rows, so the list
 * filters, counts and pages in Elasticsearch. Rows are rebuilt one group at a
 * time: a property with its auctions and review cases, or a review case that
 * has no property yet. Each row is stored once per audience, because without
 * review access a review row never replaces the catalogue row.
 */
export type WorkflowAudience = 'reviewers' | 'catalogue'

export type WorkflowIndexDocument = {
  audience: WorkflowAudience
  groupKey: string
  reviewCaseIds: string[]
  id: string
  kind: CatalogueWorkflowRow['kind']
  bucket: CatalogueWorkflowRow['bucket']
  city: string | null
  cityLower: string | null
  bankName: string | null
  bankNameLower: string | null
  propertyType: string | null
  platform: string | null
  status: string | null
  startsAt: string | null
  startsDay: string | null
  updatedAt: string
  searchText: string
  indexedAt: string
  row: CatalogueWorkflowItem
}

const keyword = { type: 'keyword' } as const

export const catalogueWorkflowMappings = {
  dynamic: 'strict',
  properties: {
    audience: keyword,
    groupKey: keyword,
    reviewCaseIds: keyword,
    id: keyword,
    kind: keyword,
    bucket: keyword,
    city: keyword,
    cityLower: keyword,
    bankName: keyword,
    bankNameLower: keyword,
    propertyType: keyword,
    platform: keyword,
    status: keyword,
    // ISO strings compared as text, exactly as the rows are.
    startsAt: keyword,
    startsDay: keyword,
    updatedAt: keyword,
    searchText: keyword,
    indexedAt: { type: 'date' },
    row: { type: 'object', enabled: false }
  }
} as const

export function workflowIndexName() {
  return env.ELASTICSEARCH_CATALOGUE_WORKFLOW_INDEX
}

export async function ensureCatalogueWorkflowIndex(client: Client) {
  const index = workflowIndexName()
  const created = await createIndexIfMissing(client, {
    index,
    mappings: catalogueWorkflowMappings
  })
  if (!created) {
    // Existing index: add fields introduced after it was created.
    // dynamic:strict rejects documents that carry a field the mapping lacks.
    await client.indices.putMapping({
      index,
      properties: catalogueWorkflowMappings.properties
    })
  }
}

function groupKeyOf(reviewCase: {
  id: string
  canonicalPropertyId: string | null
  candidates: Array<{ linkedPropertyId: string | null }>
}) {
  return (
    reviewCase.canonicalPropertyId ??
    reviewCase.candidates[0]?.linkedPropertyId ??
    reviewCase.id
  )
}

/** Auction ids that each approved case's approval audit event points at. */
async function approvedAuctionIds(
  db: DbClient,
  reviewCases: WorkflowReviewCaseRecord[]
) {
  const events = await findAuditEventsByTargets(db, {
    targetType: 'review_case',
    targetIds: reviewCases
      .filter((reviewCase) => reviewCase.status === 'APPROVED')
      .map((reviewCase) => reviewCase.id),
    action: 'REVIEW_CASE_APPROVED'
  })
  const ids = new Map<string, Set<string>>()
  for (const event of events) {
    const auctionId = isPlainObject(event.afterData)
      ? event.afterData.auctionId
      : undefined
    if (typeof auctionId !== 'string') continue
    ids.set(
      event.targetId,
      (ids.get(event.targetId) ?? new Set()).add(auctionId)
    )
  }
  return ids
}

/** Matches the public page, including its current-auction selection. */
function withWebsiteVisibility(
  rows: CatalogueWorkflowRow[],
  properties: WorkflowPropertyRecord[]
): CatalogueWorkflowItem[] {
  const visibleAuctions = new Map<string, string>()
  for (const property of properties) {
    if (property.status !== 'ACTIVE') continue
    const auction = selectCurrentAuction(property.auctions)
    if (auction) visibleAuctions.set(property.id, auction.id)
  }
  return rows.map((row) => {
    const currentAuctionId = row.propertyId
      ? visibleAuctions.get(row.propertyId)
      : undefined
    const visible =
      currentAuctionId !== undefined &&
      (row.kind === 'PROPERTY' || row.id === currentAuctionId)
    return { ...row, websiteVisibility: visible ? 'VISIBLE' : 'HIDDEN' }
  })
}

function toDocument(
  audience: WorkflowAudience,
  groupKey: string,
  reviewCaseIds: string[],
  row: CatalogueWorkflowItem,
  indexedAt: string
): WorkflowIndexDocument {
  return {
    audience,
    groupKey,
    reviewCaseIds,
    id: row.id,
    kind: row.kind,
    bucket: row.bucket,
    city: row.city,
    cityLower: row.city?.toLowerCase() ?? null,
    bankName: row.bankName,
    bankNameLower: row.bankName?.toLowerCase() ?? null,
    propertyType: row.propertyType,
    platform: row.platform,
    status: row.status,
    startsAt: row.startsAt,
    startsDay: row.startsAt?.slice(0, 10) ?? null,
    updatedAt: row.updatedAt,
    searchText: [
      row.title,
      row.reference,
      row.propertyReference,
      row.city,
      row.bankName
    ]
      .filter((part) => part !== null)
      .join(' ')
      .toLowerCase(),
    indexedAt,
    row
  }
}

export function workflowDocumentId(document: WorkflowIndexDocument) {
  return `${document.audience}:${document.kind}:${document.id}`
}

/** Every workflow row of one group, for both audiences. */
function groupDocuments(
  groupKey: string,
  properties: WorkflowPropertyRecord[],
  reviewCases: WorkflowReviewCaseRecord[],
  approved: Map<string, Set<string>>,
  indexedAt = new Date().toISOString()
) {
  const reviewCaseIds = reviewCases.map((reviewCase) => reviewCase.id)
  return (['reviewers', 'catalogue'] as const).flatMap((audience) => {
    const includeReviews = audience === 'reviewers'
    const rows = buildWorkflowRecords({
      properties,
      reviewCases: includeReviews
        ? reviewCases
        : reviewCases.filter(
            (reviewCase) =>
              reviewCase.status === 'APPROVED' ||
              reviewCase.awaitingPublishAt !== null
          ),
      approvedAuctionIds: approved,
      includeReviews
    })
    return withWebsiteVisibility(rows, properties).map((row) =>
      toDocument(audience, groupKey, reviewCaseIds, row, indexedAt)
    )
  })
}

async function indexedIds(client: Client, field: string, value: string) {
  const result = await client.search<WorkflowIndexDocument>({
    index: workflowIndexName(),
    size: 10000,
    query: { term: { [field]: value } },
    _source: ['groupKey']
  })
  return result.hits.hits.map((hit) => ({
    id: hit._id as string,
    groupKey: hit._source?.groupKey
  }))
}

async function rebuildGroup(db: DbClient, client: Client, groupKey: string) {
  const [properties, candidates] = await Promise.all([
    findWorkflowProperties(db, [groupKey]),
    findWorkflowReviewCases(db, [groupKey])
  ])
  const reviewCases = candidates.filter(
    (reviewCase) => groupKeyOf(reviewCase) === groupKey
  )
  const documents = groupDocuments(
    groupKey,
    properties,
    reviewCases,
    await approvedAuctionIds(db, reviewCases)
  )
  const keep = new Set(documents.map(workflowDocumentId))
  const stale = (await indexedIds(client, 'groupKey', groupKey))
    .map((hit) => hit.id)
    .filter((id) => !keep.has(id))
  await bulkDeleteDocuments(client, workflowIndexName(), stale)
  await bulkIndexDocuments(
    client,
    workflowIndexName(),
    documents,
    workflowDocumentId
  )
}

/**
 * Rebuilds the groups a property or review case belongs to now, and any group
 * that still lists the case (it may have moved to a property). Best effort,
 * like the other projections; `npm run index:workflow` repairs the index.
 */
export async function syncCatalogueWorkflow(
  fastify: FastifyInstance,
  source: { propertyId: string } | { reviewCaseId: string }
): Promise<void> {
  try {
    const groups = new Set<string>()
    if ('propertyId' in source) groups.add(source.propertyId)
    else {
      const reviewCase = await findWorkflowReviewCaseGroupInput(
        fastify.prisma,
        source.reviewCaseId
      )
      groups.add(source.reviewCaseId)
      if (reviewCase) groups.add(groupKeyOf(reviewCase))
      for (const hit of await indexedIds(
        fastify.elasticsearch,
        'reviewCaseIds',
        source.reviewCaseId
      ))
        if (hit.groupKey) groups.add(hit.groupKey)
    }
    for (const groupKey of groups)
      await rebuildGroup(fastify.prisma, fastify.elasticsearch, groupKey)
  } catch (error) {
    fastify.log.warn(
      { err: error, ...source },
      'catalogue workflow sync failed'
    )
  }
}

const REINDEX_GROUP_BATCH = 200

export type ReindexWorkflowResult = {
  groups: number
  rows: number
  failed: number
  removed: number
}

/**
 * Rebuilds every workflow document in batches of groups. Properties and review cases
 * are read page by page, so memory stays bounded and the list keeps working while it
 * runs. Documents not rewritten by this run (and not synced since it started) are
 * removed at the end; that step is skipped when any row failed.
 */
export async function reindexCatalogueWorkflow(
  prisma: PrismaClient,
  client: Client,
  log: (line: string) => void = () => undefined
): Promise<ReindexWorkflowResult> {
  const startedAt = new Date().toISOString()
  const index = workflowIndexName()
  const done = new Set<string>()
  const result: ReindexWorkflowResult = {
    groups: 0,
    rows: 0,
    failed: 0,
    removed: 0
  }

  const rebuildBatch = async (groupKeys: string[]) => {
    const keys = [...new Set(groupKeys)].filter((key) => !done.has(key))
    if (keys.length === 0) return
    for (const key of keys) done.add(key)
    const [properties, candidates] = await Promise.all([
      findWorkflowProperties(prisma, keys),
      findWorkflowReviewCases(prisma, keys)
    ])
    const batch = new Set(keys)
    const reviewCases = candidates.filter((reviewCase) =>
      batch.has(groupKeyOf(reviewCase))
    )
    const approved = await approvedAuctionIds(prisma, reviewCases)
    const documents = keys.flatMap((key) =>
      groupDocuments(
        key,
        properties.filter((property) => property.id === key),
        reviewCases.filter((reviewCase) => groupKeyOf(reviewCase) === key),
        approved
      )
    )
    const written = await bulkIndexDocuments(
      client,
      index,
      documents,
      workflowDocumentId,
      false
    )
    result.groups += keys.length
    result.rows += written.success
    result.failed += written.failed
    log(
      `groups ${result.groups} · rows ${result.rows} · failed ${result.failed}`
    )
  }

  let afterPropertyId: string | undefined
  for (;;) {
    const ids = await findWorkflowPropertyIdPage(
      prisma,
      afterPropertyId,
      REINDEX_GROUP_BATCH
    )
    if (ids.length === 0) break
    await rebuildBatch(ids)
    afterPropertyId = ids[ids.length - 1]
  }
  let afterCaseId: string | undefined
  for (;;) {
    const page = await findWorkflowGroupInputPage(
      prisma,
      afterCaseId,
      REINDEX_GROUP_BATCH
    )
    if (page.length === 0) break
    await rebuildBatch(page.map(groupKeyOf))
    afterCaseId = page[page.length - 1]!.id
  }

  await client.indices.refresh({ index })
  if (result.failed > 0) {
    log('kept older rows because some rows failed; fix and rerun')
    return result
  }
  const removed = await client.deleteByQuery({
    index,
    query: { bool: { filter: [{ range: { indexedAt: { lt: startedAt } } }] } },
    refresh: true
  })
  result.removed = removed.deleted ?? 0
  log(`removed ${result.removed} rows that no longer exist`)
  return result
}
