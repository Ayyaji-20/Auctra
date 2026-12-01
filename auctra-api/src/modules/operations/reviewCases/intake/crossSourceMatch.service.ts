import { findLatestCandidateDataForReviewCase } from '../../../../dao/ingestionCandidate.dao'
import {
  findPropertyIdsByFingerprint,
  findPropertyMatchFields,
  lockPropertyFingerprint
} from '../../../../dao/property.dao'
import { findOpenReviewCaseKeysByFingerprint } from '../../../../dao/reviewCase.dao'
import type { Prisma } from '@prisma/client'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import {
  profileFromListingData,
  profileFromProperty,
  profileFromRecord,
  type MatchProfile
} from '../../../catalogue/matching/profile'
import { compareProfiles } from '../../../catalogue/matching/propertyMatch'
import { propertyFingerprintFromRecord } from './reviewSubjectResolution.service'

type ReviewDb = Prisma.TransactionClient

export type FingerprintHouse = {
  propertyId: string | null
  openCaseId: string | null
  reviewSubjectKey: string | null
}

/** Same address key, but the details contradict each other (e.g. different borrower). */
export type BlockedMatch = FingerprintHouse & { blockedBy: string[] }

export type FingerprintGrouping =
  | { kind: 'skip' }
  | { kind: 'none'; fingerprint: string; blocked?: BlockedMatch }
  | { kind: 'one'; fingerprint: string; house: FingerprintHouse }
  | { kind: 'many'; fingerprint: string; propertyIds: string[] }

/** True when cross-source grouping found an exact propertyFingerprint match. */
export function hasPossibleDuplicateFromGrouping(
  kind: FingerprintGrouping['kind']
): boolean {
  return kind === 'one' || kind === 'many'
}

export function matchablePropertyFingerprint(
  record: IngestionRecord
): string | null {
  const city = record.property.address?.city?.trim()
  if (!city) {
    return null
  }
  return propertyFingerprintFromRecord(record)
}

export function groupFingerprintHits(input: {
  properties: Array<{ id: string }>
  openCases: Array<{
    id: string
    canonicalPropertyId: string | null
    reviewSubjectKey: string
  }>
}): Exclude<FingerprintGrouping, { kind: 'skip' }> {
  const propertyIds = input.properties.map((property) => property.id)
  const houses: FingerprintHouse[] = []

  for (const property of input.properties) {
    const openCase = input.openCases.find(
      (reviewCase) => reviewCase.canonicalPropertyId === property.id
    )
    houses.push({
      propertyId: property.id,
      openCaseId: openCase?.id ?? null,
      reviewSubjectKey: openCase?.reviewSubjectKey ?? null
    })
  }

  for (const reviewCase of input.openCases) {
    if (
      reviewCase.canonicalPropertyId &&
      propertyIds.includes(reviewCase.canonicalPropertyId)
    ) {
      continue
    }
    if (reviewCase.canonicalPropertyId) {
      houses.push({
        propertyId: reviewCase.canonicalPropertyId,
        openCaseId: reviewCase.id,
        reviewSubjectKey: reviewCase.reviewSubjectKey
      })
      continue
    }
    houses.push({
      propertyId: null,
      openCaseId: reviewCase.id,
      reviewSubjectKey: reviewCase.reviewSubjectKey
    })
  }

  if (houses.length >= 2 || input.properties.length >= 2) {
    return {
      kind: 'many',
      fingerprint: '',
      propertyIds
    }
  }
  if (houses.length === 0) {
    return { kind: 'none', fingerprint: '' }
  }
  return { kind: 'one', fingerprint: '', house: houses[0]! }
}

export async function resolveCrossSourceGrouping(
  db: ReviewDb,
  record: IngestionRecord
): Promise<FingerprintGrouping> {
  const fingerprint = matchablePropertyFingerprint(record)
  if (!fingerprint) {
    return { kind: 'skip' }
  }

  await lockPropertyFingerprint(db, fingerprint)

  // Two rows are enough to tell "none", "exactly one" and "ambiguous" apart.
  const properties = await findPropertyIdsByFingerprint(db, fingerprint, 2)
  const openCases = await findOpenReviewCaseKeysByFingerprint(
    db,
    fingerprint,
    2
  )
  const grouped = groupFingerprintHits({ properties, openCases })
  if (grouped.kind === 'one') {
    const blocked = await findContradiction(db, record, grouped.house)
    if (blocked) {
      return { kind: 'none', fingerprint, blocked }
    }
  }
  return { ...grouped, fingerprint }
}

async function houseProfiles(
  db: ReviewDb,
  house: FingerprintHouse
): Promise<MatchProfile[]> {
  const profiles: MatchProfile[] = []
  if (house.openCaseId) {
    const data = await findLatestCandidateDataForReviewCase(
      db,
      house.openCaseId
    )
    if (data) profiles.push(profileFromListingData(data))
  }
  if (house.propertyId) {
    const row = await findPropertyMatchFields(db, house.propertyId)
    if (row) {
      const { auctions, ...property } = row
      profiles.push(profileFromProperty(property, auctions[0]))
    }
  }
  return profiles
}

async function findContradiction(
  db: ReviewDb,
  record: IngestionRecord,
  house: FingerprintHouse
): Promise<BlockedMatch | null> {
  const incoming = profileFromRecord(record)
  const blockedBy = new Set(
    (await houseProfiles(db, house)).flatMap(
      (profile) => compareProfiles(incoming, profile).blockedBy
    )
  )
  return blockedBy.size > 0 ? { ...house, blockedBy: [...blockedBy] } : null
}
