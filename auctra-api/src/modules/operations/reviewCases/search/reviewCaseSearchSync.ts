import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '@prisma/client'
import {
  findManyReviewCases,
  updateManyReviewCases,
  updateReviewCaseById
} from '../../../../dao/reviewCase.dao'
import { findLatestAuditEvent } from '../../../../dao/auditEvent.dao'
import { isPlainObject } from '../../../../shared/objects'
import {
  effectiveData,
  normalizedBaseForCandidate
} from '../../candidates/candidateEffectiveData'
import {
  candidatePropertyInputFromEffective,
  computePropertyFingerprint
} from '../../../catalogue/propertyFingerprint.service'
import { findReviewCaseDuplicates } from '../reviewCaseDuplicate.service'
import { buildReviewCaseSearchDocument } from './reviewCaseSearchDocument'
import {
  deleteReviewCaseDocument,
  upsertReviewCaseDocument
} from './reviewCaseSearchProjection.service'
import { selectPrimaryCandidate } from '../reviewCaseRules'
import { summarizeReviewCase } from '../reviewCaseSummary'
import { batchResolveCatalogueContextsForList } from '../reviewCaseViewModel.service'
import { syncCatalogueWorkflow } from '../../catalogue/catalogueWorkflowIndex'

async function lastCorrectedByForCandidates(
  prisma: PrismaClient,
  candidateIds: string[]
): Promise<string | null> {
  if (candidateIds.length === 0) {
    return null
  }
  const audit = await findLatestAuditEvent(prisma, {
    targetType: 'ingestion_candidate',
    targetId: { in: candidateIds },
    action: 'CANDIDATE_CORRECTED'
  })
  return audit?.actorUserId ?? null
}

export type ResolvePossibleDuplicateResult = {
  hasPossibleDuplicate: boolean
  matchedCaseIds: string[]
}

export async function resolveCaseHasPossibleDuplicateWithPartners(
  prisma: PrismaClient,
  reviewCase: {
    id: string
    propertyFingerprint: string | null
    canonicalPropertyId: string | null
    hasPossibleDuplicate: boolean
  },
  effectiveProperty: Record<string, unknown> | null
): Promise<ResolvePossibleDuplicateResult> {
  const result = await findReviewCaseDuplicates(
    prisma,
    reviewCase,
    effectiveProperty,
    { limitCases: 10, limitProperties: 5 }
  )
  const matchedCaseIds = result.caseMatches
    .map((m) => m.reviewCaseId)
    .filter((id): id is string => Boolean(id && id !== reviewCase.id))

  return {
    hasPossibleDuplicate: result.hasPossibleDuplicate,
    matchedCaseIds
  }
}

export async function buildReviewCaseSearchDocumentForId(
  prisma: PrismaClient,
  reviewCaseId: string
) {
  const res = await buildReviewCaseSearchDocumentWithMatchesForId(
    prisma,
    reviewCaseId
  )
  return res?.document ?? null
}

export async function buildReviewCaseSearchDocumentWithMatchesForId(
  prisma: PrismaClient,
  reviewCaseId: string
) {
  const [reviewCase] = await findManyReviewCases(
    prisma,
    { id: reviewCaseId },
    1
  )
  if (!reviewCase) {
    return null
  }

  const primary =
    reviewCase.candidates.length > 0
      ? selectPrimaryCandidate(reviewCase.candidates)
      : null
  const effective = primary
    ? effectiveData(
        normalizedBaseForCandidate(primary.rawData, primary.normalizedData),
        primary.correctedData
      )
    : null
  const property =
    effective && isPlainObject(effective.property)
      ? (effective.property as Record<string, unknown>)
      : null

  const { hasPossibleDuplicate, matchedCaseIds } =
    await resolveCaseHasPossibleDuplicateWithPartners(
      prisma,
      reviewCase,
      property
    )

  if (hasPossibleDuplicate !== reviewCase.hasPossibleDuplicate) {
    // Best effort: the flag is re-derived on every sync.
    await updateReviewCaseById(prisma, reviewCase.id, {
      hasPossibleDuplicate
    }).catch(() => {})
  }

  // Ensure matched partner cases also have hasPossibleDuplicate: true in DB
  if (hasPossibleDuplicate && matchedCaseIds.length > 0) {
    await updateManyReviewCases(
      prisma,
      { id: { in: matchedCaseIds }, hasPossibleDuplicate: false },
      { hasPossibleDuplicate: true }
    ).catch(() => {})
  }

  const catalogueContexts = await batchResolveCatalogueContextsForList(prisma, [
    reviewCase
  ])
  const summary = summarizeReviewCase(
    reviewCase,
    catalogueContexts.get(reviewCase.id) ?? null,
    hasPossibleDuplicate
  )

  const validationCodes = [
    ...(summary.blockingCount > 0 ? ['MISSING_REQUIRED_FIELD'] : []),
    ...reviewCase.candidates.flatMap((candidate) =>
      candidate.validationErrors.map((error) => error.code)
    )
  ]
  const pendingGroupIds = reviewCase.approvalSteps
    .filter((step) => step.status === 'PENDING')
    .map((step) => step.groupId)

  const lastCorrectedByUserId = await lastCorrectedByForCandidates(
    prisma,
    reviewCase.candidates.map((candidate) => candidate.id)
  )

  const identityFingerprint =
    computePropertyFingerprint(candidatePropertyInputFromEffective(property)) ??
    ''

  const document = buildReviewCaseSearchDocument(summary, {
    sourceId: primary?.batch.crawlRun.sourceId ?? null,
    identityFingerprint,
    pendingGroupIds,
    lastCorrectedByUserId,
    validationCodes,
    approvalStepCount: reviewCase.approvalSteps.filter(
      (step) => step.status !== 'CANCELLED'
    ).length
  })

  return {
    document,
    matchedCaseIds: hasPossibleDuplicate ? matchedCaseIds : []
  }
}

/** Best-effort sync of one review case into operations_review. */
export async function syncReviewCaseSearchIndex(
  fastify: FastifyInstance,
  reviewCaseId: string,
  action: 'upsert' | 'delete' = 'upsert',
  visited: Set<string> = new Set()
): Promise<void> {
  if (visited.has(reviewCaseId)) {
    return
  }
  visited.add(reviewCaseId)
  await syncCatalogueWorkflow(fastify, { reviewCaseId })

  try {
    if (action === 'delete') {
      await deleteReviewCaseDocument(fastify.elasticsearch, reviewCaseId)
      return
    }
    const result = await buildReviewCaseSearchDocumentWithMatchesForId(
      fastify.prisma,
      reviewCaseId
    )
    if (!result?.document) {
      await deleteReviewCaseDocument(fastify.elasticsearch, reviewCaseId)
      return
    }
    await upsertReviewCaseDocument(fastify.elasticsearch, result.document)

    // Two-way reciprocal sync: matched duplicate partner review cases must also be updated and indexed
    if (result.matchedCaseIds.length > 0) {
      for (const partnerId of result.matchedCaseIds) {
        if (!visited.has(partnerId)) {
          await syncReviewCaseSearchIndex(fastify, partnerId, 'upsert', visited)
        }
      }
    }
  } catch (error) {
    fastify.log.warn(
      { err: error, reviewCaseId },
      action === 'delete'
        ? 'review case search delete failed'
        : 'review case search index failed'
    )
  }
}

async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let index = 0

  const worker = async () => {
    while (index < items.length) {
      const current = index++
      results[current] = await fn(items[current]!)
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker()
  )
  await Promise.all(workers)
  return results
}

/**
 * Builds search documents for a batch of review case IDs.
 *
 * Concurrency is bounded to avoid exhausting the Prisma connection pool.
 */
export async function buildReviewCaseSearchDocumentsForIds(
  prisma: PrismaClient,
  ids: string[],
  concurrency = 4
): Promise<
  ReturnType<typeof buildReviewCaseSearchDocumentForId> extends Promise<infer T>
    ? Exclude<T, null>[]
    : never
> {
  const results = await mapConcurrent(ids, concurrency, (id) =>
    buildReviewCaseSearchDocumentForId(prisma, id)
  )
  return results.filter(
    (doc): doc is Exclude<typeof doc, null> => doc !== null
  ) as any
}
