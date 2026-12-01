import type { DbClient } from '../../../infra/db'
import { isPlainObject } from '../../../shared/objects'
import { findOpenReviewCasesForHint } from '../../../dao/reviewCase.dao'
import { formatReviewReference } from '../../../lib/reviewReference'
import type { PossiblePropertyMatchOut } from '../../../interfaces/candidate.interface'
import {
  HINT_POOL,
  candidatePropertyInputFromEffective,
  classifyPropertyHint,
  computePropertyFingerprint,
  computePropertyFingerprintFromListing,
  findPossiblePropertyMatches,
  sortHints
} from '../../catalogue/propertyFingerprint.service'
import { cityQueryValues } from '../../catalogue/matching/normalize'
import { profileFromListingData } from '../../catalogue/matching/profile'
import { compareProfiles } from '../../catalogue/matching/propertyMatch'

export type MatchedReviewCase = Awaited<
  ReturnType<typeof findOpenReviewCasesForHint>
>[number]

export type ReviewCaseDuplicateResult = {
  hasPossibleDuplicate: boolean
  matchedCases: MatchedReviewCase[]
  caseMatches: PossiblePropertyMatchOut[]
  propertyMatches: PossiblePropertyMatchOut[]
  possibleMatches: PossiblePropertyMatchOut[]
}

export type ReviewCaseDuplicateInput = {
  id: string
  canonicalPropertyId?: string | null
  propertyFingerprint?: string | null
  hasPossibleDuplicate?: boolean
}

function addressSummaryFromCandidate(
  property: Record<string, unknown> | null
): string {
  const address = isPlainObject(property?.address) ? property.address : null
  const parts = [
    typeof address?.line1 === 'string' ? address.line1 : null,
    typeof address?.city === 'string' ? address.city : null,
    typeof address?.state === 'string' ? address.state : null,
    typeof address?.postalCode === 'string' ? address.postalCode : null
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : 'Matched Review Case'
}

function candidateProperty(
  normalized: unknown
): Record<string, unknown> | null {
  if (!isPlainObject(normalized)) return null
  return isPlainObject(normalized.property) ? normalized.property : null
}

async function openCasesToScore(
  prisma: DbClient,
  fingerprint: string | null,
  cities: string[],
  excludeCaseId: string
): Promise<MatchedReviewCase[]> {
  const exact = fingerprint
    ? await findOpenReviewCasesForHint(prisma, {
        propertyFingerprint: fingerprint,
        excludeCaseId,
        take: HINT_POOL
      })
    : []
  const pool = await findOpenReviewCasesForHint(prisma, {
    cities,
    excludeCaseId,
    take: HINT_POOL
  })
  return [...new Map([...exact, ...pool].map((row) => [row.id, row])).values()]
}

async function scoreOpenCases(
  prisma: DbClient,
  input: {
    fingerprint: string | null
    listing: unknown
    city?: string | null
    excludeCaseId: string
    limit: number
  }
): Promise<{
  matches: PossiblePropertyMatchOut[]
  cases: MatchedReviewCase[]
}> {
  const cities = cityQueryValues(input.city)
  if (cities.length === 0) return { matches: [], cases: [] }

  const rows = await openCasesToScore(
    prisma,
    input.fingerprint,
    cities,
    input.excludeCaseId
  )
  const incoming = profileFromListingData(input.listing)
  const scored: Array<{
    match: PossiblePropertyMatchOut
    reviewCase: MatchedReviewCase
  }> = []

  for (const reviewCase of rows) {
    const normalized = reviewCase.candidates[0]?.normalizedData
    const property = candidateProperty(normalized)
    const otherFingerprint =
      reviewCase.propertyFingerprint === input.fingerprint
        ? reviewCase.propertyFingerprint
        : computePropertyFingerprintFromListing(normalized)
    const hint = classifyPropertyHint(
      input.fingerprint,
      otherFingerprint,
      compareProfiles(incoming, profileFromListingData(normalized))
    )
    if (!hint) continue
    scored.push({
      reviewCase,
      match: {
        propertyId: reviewCase.id,
        reviewCaseId: reviewCase.id,
        reviewReference: formatReviewReference(reviewCase.referenceNumber),
        title: typeof property?.title === 'string' ? property.title : undefined,
        addressSummary: addressSummaryFromCandidate(property),
        ...hint,
        kind: 'REVIEW_CASE'
      }
    })
  }

  scored.sort((left, right) => sortHints(left.match, right.match))
  const kept = scored.slice(0, input.limit)
  return {
    matches: kept.map((row) => row.match),
    cases: kept.map((row) => row.reviewCase)
  }
}

export async function findReviewCaseDuplicates(
  prisma: DbClient,
  reviewCase: ReviewCaseDuplicateInput,
  effectiveProperty: Record<string, unknown> | null,
  options?: {
    limitCases?: number
    limitProperties?: number
  }
): Promise<ReviewCaseDuplicateResult> {
  const propertyInput = candidatePropertyInputFromEffective(effectiveProperty)
  const fingerprint = propertyInput.address?.city?.trim()
    ? computePropertyFingerprint(propertyInput)
    : null
  const listing = effectiveProperty ? { property: effectiveProperty } : null

  const propertyMatches = listing
    ? await findPossiblePropertyMatches(prisma, propertyInput, {
        excludePropertyId: reviewCase.canonicalPropertyId ?? undefined,
        limit: options?.limitProperties ?? 10,
        listing
      })
    : []
  const caseHints = listing
    ? await scoreOpenCases(prisma, {
        fingerprint,
        listing,
        city: propertyInput.address?.city,
        excludeCaseId: reviewCase.id,
        limit: options?.limitCases ?? 10
      })
    : { matches: [], cases: [] }

  const caseMatches = caseHints.matches
  const possibleMatches = [...caseMatches, ...propertyMatches]
  return {
    hasPossibleDuplicate: possibleMatches.length > 0,
    matchedCases: caseHints.cases,
    caseMatches,
    propertyMatches,
    possibleMatches
  }
}
