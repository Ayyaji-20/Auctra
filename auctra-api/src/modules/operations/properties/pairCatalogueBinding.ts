import type { Prisma } from '@prisma/client'
import { findPropertyByIdOrThrow } from '../../../dao/property.dao'
import { findReviewCaseSubjectsForCycle } from '../../../dao/reviewCaseSubject.dao'
import {
  findLatestMaterializedReviewCase,
  findReviewCaseApprovalRecord,
  findLockedPublicationAuction
} from '../../../dao/propertyPairPublication.dao'
import { canonicalRequestHash } from '../../../shared/canonicalHash'
import { ConflictError } from '../../../http/errors'
import { isPlainObject } from '../../../shared/objects'
import { pairSubjectReferences } from '../reviewCases/approval/pairApprovalEvidence'
import {
  assertPairPublicationApproval,
  materializedPairSchema
} from './pairPublicationEvidence'

const lifecycleFields = new Set([
  'currentAuctionId',
  'currentAuctionStartsAt',
  'currentReservePrice',
  'currentBankName',
  'locationId',
  'version',
  'publicSnapshotVersion',
  'status',
  'createdAt',
  'updatedAt',
  'createdById',
  'updatedById',
  'publishedAt',
  'publishedById',
  'unpublishedAt',
  'unpublishedById',
  'unpublishReason',
  'archivedAt',
  'archivedById',
  'archiveReason'
])

export async function pairCatalogueHash(
  tx: Prisma.TransactionClient,
  links: {
    propertyId: string
    sourceListingId: string
    auctionId: string | null
  }
) {
  if (!links.auctionId)
    throw new ConflictError(
      'Reviewed auction is missing',
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  const property = await findPropertyByIdOrThrow(tx, links.propertyId)
  const auction = await findLockedPublicationAuction(tx, links.auctionId)
  if (
    !auction ||
    auction.propertyId !== property.id ||
    auction.sourceListingId !== links.sourceListingId
  )
    throw new ConflictError(
      'Reviewed auction link changed',
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  const content = Object.fromEntries(
    Object.entries(property).filter(([key]) => !lifecycleFields.has(key))
  )
  const {
    version: _version,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...auctionContent
  } = auction
  // Normalize database decimals, dates and bigint IDs before canonical hashing.
  return canonicalRequestHash(
    JSON.parse(
      JSON.stringify(
        { property: content, auction: auctionContent },
        (_key, value) => (typeof value === 'bigint' ? value.toString() : value)
      )
    )
  )
}

export async function materializedPairBinding(
  tx: Prisma.TransactionClient,
  reviewCaseId: string,
  cycle: number,
  links: {
    propertyId: string
    sourceListingId: string
    auctionId: string | null
  }
) {
  const subjects = await findReviewCaseSubjectsForCycle(tx, reviewCaseId, cycle)
  if (!subjects.length) return {}
  if (subjects.length !== 2)
    throw new ConflictError(
      'Incomplete review pair',
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  return {
    publicationPair: {
      cycle,
      subjects: pairSubjectReferences(subjects),
      catalogueHash: await pairCatalogueHash(tx, links)
    }
  }
}

export async function assertMaterializedPairPublishable(
  tx: Prisma.TransactionClient,
  propertyId: string
) {
  const reviewCase = await findLatestMaterializedReviewCase(tx, propertyId)
  if (!reviewCase) return null
  const subjects = await assertPairPublicationApproval(
    tx,
    reviewCase.id,
    reviewCase.approvalCycle
  )
  const record = (await findReviewCaseApprovalRecord(tx, reviewCase.id))
    ?.approvalRecord
  if (!subjects && (!isPlainObject(record) || !('publicationPair' in record)))
    return null
  const parsed = materializedPairSchema.safeParse(record)
  if (
    !subjects ||
    !parsed.success ||
    parsed.data.propertyId !== propertyId ||
    parsed.data.publicationPair.cycle !== reviewCase.approvalCycle ||
    canonicalRequestHash(parsed.data.publicationPair.subjects) !==
      canonicalRequestHash(subjects) ||
    parsed.data.publicationPair.catalogueHash !==
      (await pairCatalogueHash(tx, parsed.data))
  )
    throw new ConflictError(
      'Catalogue content no longer matches the approved pair',
      'REVIEW_CASE_PAIR_NOT_PUBLISHABLE'
    )
  return {
    reviewCaseId: reviewCase.id,
    reviewCaseVersion: reviewCase.version,
    ...parsed.data
  }
}
