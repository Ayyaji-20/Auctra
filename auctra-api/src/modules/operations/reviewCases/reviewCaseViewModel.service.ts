import type { CandidateQueueDisposition } from '@prisma/client'
import type { EffectiveRecord } from '../../../schemas/effectiveRecord'
import { isPlainObject } from '../../../shared/objects'
import type { DbClient } from '../../../infra/db'
import { findManyPropertiesByIds } from '../../../dao/property.dao'
import { findManySourceListingsByIds } from '../../../dao/sourceListing.dao'
import { findManyAuctionsBySourceListingIds } from '../../../dao/auction.dao'
import { selectPrimaryCandidate } from './reviewCaseRules'
import type {
  ReviewCaseContributionOut,
  ReviewCaseDetailOut
} from '../../../interfaces/reviewCase.interface'
import {
  buildEnrichedEffective,
  buildUnionFromContributions,
  hasUnresolvedUnionConflicts,
  type CandidateContribution,
  type FieldSelectionInput
} from './candidateUnion'
import {
  effectiveData,
  normalizedBaseForCandidate
} from '../candidates/candidateEffectiveData'
import {
  buildCatalogueFieldDiff,
  buildExistingCatalogueOut,
  catalogueEffectiveFromRecords,
  resolveReviewCaseCatalogueContext,
  type ReviewCaseCatalogueContext
} from './reviewCaseCatalogue.service'
import {
  diffCandidateAssetClass,
  diffCandidateAuction,
  diffCandidateProperty
} from '../../catalogue/candidateFieldDiff'
import type { LoadedReviewCase } from './reviewCaseQuery.service'
import {
  buildContributionsFromCandidates,
  type ReviewCaseContributionCandidate
} from './reviewCaseContributions'

type ReviewCaseUnionInput = {
  fieldSelections: LoadedReviewCase['fieldSelections']
  candidates: ReviewCaseContributionCandidate[]
}

export function parseReviewCaseFieldSelections(
  reviewCase: Pick<ReviewCaseUnionInput, 'fieldSelections'>
): Record<string, FieldSelectionInput> {
  return isPlainObject(reviewCase.fieldSelections)
    ? (reviewCase.fieldSelections as Record<string, FieldSelectionInput>)
    : {}
}

export async function resolveCatalogueContextForReviewCase(
  db: DbClient,
  reviewCase: LoadedReviewCase,
  primary = reviewCase.candidates.length > 0
    ? selectPrimaryCandidate(reviewCase.candidates)
    : undefined
): Promise<ReviewCaseCatalogueContext | null> {
  if (reviewCase.catalogueActionIntent === 'CREATE' || !primary) {
    return null
  }

  return resolveReviewCaseCatalogueContext(db, {
    canonicalPropertyId: reviewCase.canonicalPropertyId,
    linkedPropertyId: primary.linkedPropertyId,
    linkedSourceListingId: primary.linkedSourceListingId
  })
}

export type ReviewCaseUnionState = {
  fieldSelections: Record<string, FieldSelectionInput>
  contributions: CandidateContribution[]
  union: ReturnType<typeof buildUnionFromContributions>
  mergedDraft: EffectiveRecord
  catalogueEffective: EffectiveRecord | null
  catalogueContext: ReviewCaseCatalogueContext | null
}

export function buildReviewCaseUnionState(
  reviewCase: ReviewCaseUnionInput,
  catalogueEffective: EffectiveRecord | null
): Pick<
  ReviewCaseUnionState,
  | 'fieldSelections'
  | 'contributions'
  | 'union'
  | 'mergedDraft'
  | 'catalogueEffective'
> {
  const fieldSelections = parseReviewCaseFieldSelections(reviewCase)
  const contributions = buildContributionsFromCandidates(reviewCase.candidates)
  const union = buildUnionFromContributions(
    contributions,
    fieldSelections,
    catalogueEffective
  )
  const mergedDraft = buildEnrichedEffective(
    contributions,
    fieldSelections,
    catalogueEffective
  )

  return {
    fieldSelections,
    contributions,
    union,
    mergedDraft,
    catalogueEffective
  }
}

export async function assembleReviewCaseUnionState(
  db: DbClient,
  reviewCase: LoadedReviewCase
): Promise<ReviewCaseUnionState> {
  const catalogueContext = await resolveCatalogueContextForReviewCase(
    db,
    reviewCase
  )
  const catalogueEffective = catalogueContext?.catalogueEffective ?? null

  return {
    ...buildReviewCaseUnionState(reviewCase, catalogueEffective),
    catalogueContext
  }
}

export function reviewCaseHasUnresolvedConflicts(
  reviewCase: ReviewCaseUnionInput,
  catalogueEffective: EffectiveRecord | null
): boolean {
  const { union } = buildReviewCaseUnionState(reviewCase, catalogueEffective)
  return hasUnresolvedUnionConflicts(union.conflicts)
}

export function buildReviewCaseContributionsOut(
  reviewCase: LoadedReviewCase
): ReviewCaseContributionOut[] {
  return reviewCase.candidates.map((candidate) => ({
    candidateId: candidate.id,
    sourceId: candidate.batch.crawlRun.sourceId,
    sourceCode: candidate.batch.crawlRun.source.code,
    sourceUrl: candidate.sourceUrl,
    version: candidate.version,
    observedAt: candidate.observedAt.toISOString(),
    status: candidate.status,
    queueDisposition: candidate.queueDisposition,
    resolution: candidate.observationResolution,
    effective: effectiveData(
      normalizedBaseForCandidate(candidate.rawData, candidate.normalizedData),
      candidate.correctedData
    )
  }))
}

export function buildReviewCaseFieldDiffs(
  reviewCase: LoadedReviewCase,
  input: {
    catalogueContext: ReviewCaseCatalogueContext | null
    mergedDraft: EffectiveRecord
  }
): {
  fieldDiff: ReviewCaseDetailOut['fieldDiff']
  proposedCatalogueDiff: ReviewCaseDetailOut['proposedCatalogueDiff']
} {
  const primary =
    reviewCase.candidates.length > 0
      ? selectPrimaryCandidate(reviewCase.candidates)
      : null
  const primaryEffective = primary
    ? effectiveData(
        normalizedBaseForCandidate(primary.rawData, primary.normalizedData),
        primary.correctedData
      )
    : input.mergedDraft

  const effectiveProperty =
    primaryEffective.property ?? input.mergedDraft.property ?? null
  const effectiveAuction =
    primaryEffective.auction ?? input.mergedDraft.auction ?? null

  const emptyDiff = { assetClass: [], property: [], auction: [] }

  if (!input.catalogueContext) {
    return { fieldDiff: emptyDiff, proposedCatalogueDiff: emptyDiff }
  }

  return {
    fieldDiff: {
      assetClass: diffCandidateAssetClass(
        primaryEffective.assetClass ?? input.mergedDraft.assetClass,
        input.catalogueContext.property.assetClass
      ),
      property: diffCandidateProperty(
        effectiveProperty,
        input.catalogueContext.property
      ),
      auction: diffCandidateAuction(
        effectiveAuction,
        input.catalogueContext.auction
      )
    },
    proposedCatalogueDiff: buildCatalogueFieldDiff(
      input.mergedDraft,
      input.catalogueContext
    )
  }
}

const emptyCatalogue: ReviewCaseDetailOut['existingCatalogue'] = {
  sourceListing: null,
  property: null,
  auction: null
}

export function existingCatalogueFromContext(
  catalogueContext: ReviewCaseCatalogueContext | null
): ReviewCaseDetailOut['existingCatalogue'] {
  return catalogueContext?.existingCatalogue ?? emptyCatalogue
}

type ListCaseRow = {
  id: string
  catalogueActionIntent: LoadedReviewCase['catalogueActionIntent']
  canonicalPropertyId: string | null
  fieldSelections: LoadedReviewCase['fieldSelections']
  candidates: Array<
    ReviewCaseContributionCandidate & {
      queueDisposition: CandidateQueueDisposition
      linkedPropertyId: string | null
      linkedSourceListingId: string | null
    }
  >
}

export async function batchResolveCatalogueContextsForList(
  db: DbClient,
  cases: ListCaseRow[]
): Promise<Map<string, ReviewCaseCatalogueContext>> {
  const contexts = new Map<string, ReviewCaseCatalogueContext>()
  const lookups: Array<{
    reviewCaseId: string
    propertyId: string
    linkedSourceListingId: string | null
  }> = []

  for (const reviewCase of cases) {
    if (reviewCase.catalogueActionIntent === 'CREATE') {
      continue
    }
    const primary =
      reviewCase.candidates.length > 0
        ? selectPrimaryCandidate(reviewCase.candidates)
        : null
    if (!primary) {
      continue
    }
    const propertyId =
      reviewCase.canonicalPropertyId ?? primary.linkedPropertyId
    if (!propertyId) {
      continue
    }
    lookups.push({
      reviewCaseId: reviewCase.id,
      propertyId,
      linkedSourceListingId: primary.linkedSourceListingId
    })
  }

  if (lookups.length === 0) {
    return contexts
  }

  const propertyIds = [...new Set(lookups.map((item) => item.propertyId))]
  const listingIds = [
    ...new Set(
      lookups
        .map((item) => item.linkedSourceListingId)
        .filter((id): id is string => id !== null)
    )
  ]

  const [properties, listings] = await Promise.all([
    findManyPropertiesByIds(db, propertyIds),
    listingIds.length > 0
      ? findManySourceListingsByIds(db, listingIds)
      : Promise.resolve([])
  ])

  const propertyById = new Map(
    properties.map((property) => [property.id, property])
  )
  const listingById = new Map(listings.map((listing) => [listing.id, listing]))

  const auctions =
    listingIds.length > 0
      ? await findManyAuctionsBySourceListingIds(db, listingIds)
      : []

  const auctionByListingId = new Map<string, (typeof auctions)[number]>()
  for (const auction of auctions) {
    if (!auctionByListingId.has(auction.sourceListingId)) {
      auctionByListingId.set(auction.sourceListingId, auction)
    }
  }

  for (const lookup of lookups) {
    const property = propertyById.get(lookup.propertyId)
    if (!property) {
      continue
    }
    const sourceListing = lookup.linkedSourceListingId
      ? (listingById.get(lookup.linkedSourceListingId) ?? null)
      : null
    const auction = sourceListing
      ? (auctionByListingId.get(sourceListing.id) ?? null)
      : null

    contexts.set(lookup.reviewCaseId, {
      property,
      sourceListing,
      auction,
      existingCatalogue: buildExistingCatalogueOut({
        property,
        sourceListing,
        auction
      }),
      catalogueEffective: catalogueEffectiveFromRecords(property, auction)
    })
  }

  return contexts
}
