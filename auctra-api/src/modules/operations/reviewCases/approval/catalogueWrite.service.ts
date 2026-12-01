import type { Prisma } from '@prisma/client'
import {
  ConflictError,
  UnprocessableEntityError
} from '../../../../http/errors'
import { isPrismaUniqueConstraintError } from '../../../../infra/prismaErrors'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import {
  diffCandidateAuction,
  diffCandidateProperty,
  hasMaterialFieldDiff
} from '../../../catalogue/candidateFieldDiff'
import { assertRecordMaterializable } from '../../../catalogue/catalogueCompleteness'
import {
  findOrCreateAuctionForListing,
  listingCreateDataFromRecord,
  propertyCreateDataFromRecord,
  propertyUpdateDataFromRecord
} from '../../../catalogue/catalogueMaterialization'
import { resolveSourceListingByIdentity } from '../../../catalogue/sourceListingIdentity.service'
import {
  extractDocumentMetadata,
  persistPropertyDocuments
} from '../../../catalogue/propertyDocument.service'
import {
  assertDocumentDecisionsMatch,
  documentsForApprovalPersist
} from './approvalDocuments'
import type { ApprovalDocumentDecision } from '../../../../schemas/approvalDocuments'
import {
  createProperty,
  findPropertyById,
  updatePropertyById
} from '../../../../dao/property.dao'
import {
  createSourceListing,
  updateSourceListingById
} from '../../../../dao/sourceListing.dao'
import { findLatestAuctionBySourceListingId } from '../../../../dao/auction.dao'
import type {
  CandidateApprovalContext,
  CatalogueLinks
} from './candidateApprovalContext'
import {
  materializeSourceListingForProperty,
  reactivationListingPatch
} from './candidateListingResolution'
import { findDeletedChecksums } from '../../../../dao/ingestionAssetUpload.dao'

export type { CandidateApprovalContext, CatalogueLinks }

export async function persistDocumentsForApproval(
  tx: Prisma.TransactionClient,
  record: IngestionRecord,
  propertyId: string,
  sourceListingId: string,
  actorUserId: string,
  decisions?: ApprovalDocumentDecision[]
): Promise<void> {
  const documents = extractDocumentMetadata(record)
  if (documents.length === 0) {
    return
  }

  const deletedChecksums = await findDeletedChecksums(
    tx,
    record.recordKey,
    documents.map((document) => document.checksumSha256)
  )

  await persistPropertyDocuments(tx, {
    propertyId,
    actorUserId,
    documents: documentsForApprovalPersist(
      documents,
      sourceListingId,
      decisions,
      deletedChecksums
    )
  })
}

async function assertFieldDiffEmpty(
  tx: Prisma.TransactionClient,
  candidate: CandidateApprovalContext,
  record: IngestionRecord
): Promise<void> {
  if (!candidate.linkedProperty || !candidate.linkedSourceListing) {
    throw new UnprocessableEntityError(
      'CONFIRM_NO_CHANGE requires linked catalogue records',
      'CANDIDATE_DECISION_INVALID'
    )
  }

  const auction = await findLatestAuctionBySourceListingId(
    tx,
    candidate.linkedSourceListingId!
  )

  const effectiveProperty = record.property ?? null
  const effectiveAuction = record.auction ?? null

  const propertyDiff = diffCandidateProperty(
    effectiveProperty,
    candidate.linkedProperty
  )
  const auctionDiff = diffCandidateAuction(effectiveAuction, auction)

  if (hasMaterialFieldDiff(propertyDiff) || hasMaterialFieldDiff(auctionDiff)) {
    throw new UnprocessableEntityError(
      'CONFIRM_NO_CHANGE requires no material differences between candidate and catalogue',
      'CANDIDATE_DECISION_INVALID'
    )
  }
}

export async function approveCreateNew(
  tx: Prisma.TransactionClient,
  ctx: CandidateApprovalContext,
  record: IngestionRecord,
  actorUserId: string,
  decisions?: ApprovalDocumentDecision[]
): Promise<CatalogueLinks> {
  const existingListing = await resolveSourceListingByIdentity(
    tx,
    ctx.sourceId,
    record
  )

  if (existingListing) {
    throw new ConflictError(
      'A source listing with this identity already exists',
      'SOURCE_LISTING_ALREADY_EXISTS'
    )
  }

  try {
    const property = await createProperty(
      tx,
      propertyCreateDataFromRecord(record, actorUserId)
    )
    // A concurrent approval may create this listing between the check above and
    // this insert. The unique index then fails this transaction (Postgres aborts it,
    // so no recovery is possible here) and the catch below answers 409.
    const listing = await createSourceListing(
      tx,
      listingCreateDataFromRecord(
        record,
        property.id,
        ctx.sourceId,
        actorUserId
      )
    )
    const auction = await findOrCreateAuctionForListing(
      tx,
      record,
      property.id,
      listing.id
    )

    await persistDocumentsForApproval(
      tx,
      record,
      property.id,
      listing.id,
      actorUserId,
      decisions
    )

    return {
      propertyId: property.id,
      sourceListingId: listing.id,
      auctionId: auction.id
    }
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      throw new ConflictError(
        'A catalogue record with this identity already exists',
        'SOURCE_LISTING_ALREADY_EXISTS'
      )
    }
    throw error
  }
}

export { materializeSourceListingForProperty }

export async function approveLinkExisting(
  tx: Prisma.TransactionClient,
  ctx: CandidateApprovalContext,
  record: IngestionRecord,
  propertyId: string,
  sourceListingId: string | undefined,
  actorUserId: string,
  decisions?: ApprovalDocumentDecision[]
): Promise<CatalogueLinks> {
  const property = await findPropertyById(tx, propertyId)
  if (!property) {
    throw new UnprocessableEntityError(
      'Specified property does not exist',
      'CANDIDATE_DECISION_INVALID'
    )
  }

  const listing = await materializeSourceListingForProperty(
    tx,
    ctx,
    record,
    propertyId,
    sourceListingId,
    actorUserId
  )

  await updatePropertyById(
    tx,
    propertyId,
    propertyUpdateDataFromRecord(record, actorUserId)
  )

  const auction = await findOrCreateAuctionForListing(
    tx,
    record,
    propertyId,
    listing.id
  )

  await persistDocumentsForApproval(
    tx,
    record,
    propertyId,
    listing.id,
    actorUserId,
    decisions
  )

  return {
    propertyId,
    sourceListingId: listing.id,
    auctionId: auction.id
  }
}

export async function approveConfirmNoChange(
  tx: Prisma.TransactionClient,
  ctx: CandidateApprovalContext,
  record: IngestionRecord,
  actorUserId: string,
  decisions?: ApprovalDocumentDecision[]
): Promise<CatalogueLinks> {
  await assertFieldDiffEmpty(tx, ctx, record)

  const propertyId = ctx.linkedPropertyId!
  const sourceListingId = ctx.linkedSourceListingId!

  if (ctx.observationResolution === 'REACTIVATED') {
    await updateSourceListingById(
      tx,
      sourceListingId,
      reactivationListingPatch('REACTIVATED')
    )
  }

  const auction = await findOrCreateAuctionForListing(
    tx,
    record,
    propertyId,
    sourceListingId
  )

  await persistDocumentsForApproval(
    tx,
    record,
    propertyId,
    sourceListingId,
    actorUserId,
    decisions
  )

  return {
    propertyId,
    sourceListingId,
    auctionId: auction.id
  }
}

export type CatalogueDecisionAction =
  'CREATE_NEW' | 'LINK_EXISTING' | 'CONFIRM_NO_CHANGE'

export async function applyCatalogueDecisionByAction(
  tx: Prisma.TransactionClient,
  input: {
    action: CatalogueDecisionAction
    ctx: CandidateApprovalContext
    record: IngestionRecord
    actorUserId: string
    propertyId?: string
    sourceListingId?: string
    documents?: ApprovalDocumentDecision[]
  }
): Promise<CatalogueLinks> {
  assertRecordMaterializable(input.record)
  assertDocumentDecisionsMatch(input.record, input.documents)
  if (input.action === 'CREATE_NEW') {
    return approveCreateNew(
      tx,
      input.ctx,
      input.record,
      input.actorUserId,
      input.documents
    )
  }
  if (input.action === 'LINK_EXISTING') {
    return approveLinkExisting(
      tx,
      input.ctx,
      input.record,
      input.propertyId!,
      input.sourceListingId,
      input.actorUserId,
      input.documents
    )
  }
  return approveConfirmNoChange(
    tx,
    input.ctx,
    input.record,
    input.actorUserId,
    input.documents
  )
}
