import type { FastifyInstance } from 'fastify'
import { NotFoundError } from '../../../http/errors'
import { findOperationsCandidateDetail } from '../../../dao/ingestionCandidate.dao'
import { findLatestAuctionBySourceListingId } from '../../../dao/auction.dao'
import { isPlainObject } from '../../../shared/objects'
import { mapValidationErrors } from '../../../lib/validationErrors'
import {
  diffCandidateAssetClass,
  diffCandidateAuction,
  diffCandidateProperty
} from '../../catalogue/candidateFieldDiff'
import { findPossiblePropertyMatches } from '../../catalogue/propertyFingerprint.service'
import { buildExistingCatalogueOut } from '../reviewCases/reviewCaseCatalogue.service'
import {
  effectiveData,
  normalizedBaseForCandidate
} from './candidateEffectiveData'
import { parseCorrectedData } from '../../../schemas/candidateData'
import type { OperationsCandidateDetailOut } from '../../../interfaces/operationsCandidate.interface'
import type { CandidateDocumentSummaryOut } from '../../../interfaces/candidate.interface'
import type { SanitizedNormalizedOut } from '../../../schemas/candidateData'
import { resolveCandidateObservation } from './candidateObservation'
import {
  approvalPreviewSource,
  buildApprovalDocumentPreviews
} from '../reviewCases/approval/approvalDocuments'

export async function getOperationsCandidateDetail(
  fastify: FastifyInstance,
  candidateId: string
): Promise<OperationsCandidateDetailOut> {
  const candidate = await findOperationsCandidateDetail(
    fastify.prisma,
    candidateId
  )

  if (!candidate) {
    throw new NotFoundError(
      'Ingestion candidate not found',
      'CANDIDATE_NOT_FOUND'
    )
  }

  const linkage = candidate.linkedSourceListingId ? 'LINKED' : 'NO_MATCH'
  const normalized = sanitizeNormalizedData(candidate.normalizedData)
  const corrected = parseCorrectedData(candidate.correctedData)
  const effective = effectiveData(
    normalizedBaseForCandidate(candidate.rawData, candidate.normalizedData),
    candidate.correctedData
  )

  let auction = null
  if (candidate.linkedSourceListingId) {
    auction = await findLatestAuctionBySourceListingId(
      fastify.prisma,
      candidate.linkedSourceListingId
    )
  }

  const observation = await resolveCandidateObservation(
    fastify.prisma,
    candidate,
    linkage
  )

  const effectiveProperty = effective.property ?? null
  const effectiveAuction = effective.auction ?? null
  const possibleMatches =
    linkage === 'NO_MATCH' && effectiveProperty
      ? await findPossiblePropertyMatches(
          fastify.prisma,
          {
            propertyType:
              typeof effectiveProperty.propertyType === 'string'
                ? effectiveProperty.propertyType
                : null,
            address: isPlainObject(effectiveProperty.address)
              ? (effectiveProperty.address as {
                  line1?: string | null
                  city?: string | null
                  state?: string | null
                  postalCode?: string | null
                  country?: string | null
                })
              : null
          },
          {
            excludePropertyId: candidate.linkedPropertyId ?? undefined,
            limit: 10,
            listing: { property: effectiveProperty, auction: effectiveAuction }
          }
        )
      : []

  return {
    candidate: {
      id: candidate.id,
      status: candidate.status,
      version: candidate.version,
      recordKey: candidate.recordKey,
      sourceRecordId: candidate.sourceRecordId,
      sourceUrl: candidate.sourceUrl,
      observedAt: candidate.observedAt.toISOString(),
      assetClass: candidate.assetClass,
      normalized,
      corrected,
      effective: sanitizeNormalizedData(effective),
      identityHash: candidate.identityHash,
      contentHash: candidate.contentHash,
      validationErrors: mapValidationErrors(candidate.validationErrors),
      documentSummary: documentSummary(candidate.normalizedData),
      documents: await buildApprovalDocumentPreviews(
        approvalPreviewSource(candidate.normalizedData, candidate.rawData),
        { db: fastify.prisma, recordKey: candidate.recordKey }
      )
    },
    sourceContext: {
      sourceId: candidate.batch.crawlRun.sourceId,
      sourceCode: candidate.batch.crawlRun.source.code,
      sourcePropertyId: sourcePropertyIdFromNormalized(
        candidate.normalizedData
      ),
      crawlRunId: candidate.batch.crawlRun.id,
      clientRunId: candidate.batch.crawlRun.clientRunId,
      batchId: candidate.batch.batchId,
      sequence: candidate.batch.sequence,
      scraperId: candidate.batch.crawlRun.scraperId,
      scraperCode: candidate.batch.crawlRun.scraper.code
    },
    linkage: {
      linkedPropertyId: candidate.linkedPropertyId,
      linkedSourceListingId: candidate.linkedSourceListingId,
      reviewCaseId: candidate.reviewCaseId,
      linkage
    },
    observation,
    existingCatalogue: buildExistingCatalogueOut({
      property: candidate.linkedProperty,
      sourceListing: candidate.linkedSourceListing,
      auction
    }),
    fieldDiff: {
      assetClass: diffCandidateAssetClass(
        effective.assetClass,
        candidate.linkedProperty?.assetClass
      ),
      property: diffCandidateProperty(
        effectiveProperty,
        candidate.linkedProperty
      ),
      auction: diffCandidateAuction(effectiveAuction, auction)
    },
    possibleMatches
  }
}

function extractDocuments(record: unknown): unknown[] {
  if (!isPlainObject(record) || !Array.isArray(record.documents)) {
    return []
  }
  return record.documents
}

function summarizeDocuments(documents: unknown[]): CandidateDocumentSummaryOut {
  const types = documents.map((document) => {
    if (!isPlainObject(document)) {
      return 'UNKNOWN'
    }
    const typeValue = document.type ?? document.documentType
    if (typeof typeValue === 'string' && typeValue.trim()) {
      return typeValue.trim()
    }
    return 'UNKNOWN'
  })

  return {
    count: documents.length,
    types: [...new Set(types)].sort()
  }
}

function sanitizeNormalizedData(
  normalized: unknown
): Partial<SanitizedNormalizedOut> {
  if (!isPlainObject(normalized)) {
    return {}
  }
  const clone = { ...normalized } as Partial<SanitizedNormalizedOut>
  const documents = extractDocuments(normalized)
  if (documents.length > 0) {
    clone.documents = summarizeDocuments(documents)
  }
  return clone
}

function documentSummary(normalized: unknown): CandidateDocumentSummaryOut {
  return summarizeDocuments(extractDocuments(normalized))
}

function sourcePropertyIdFromNormalized(normalized: unknown): string | null {
  if (!isPlainObject(normalized)) {
    return null
  }
  const value = normalized.sourcePropertyId
  return typeof value === 'string' ? value : null
}
