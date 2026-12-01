import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import type { DbClient } from '../../../infra/db'
import { ConflictError, NotFoundError } from '../../../http/errors'
import { isPrismaRecordNotFoundError } from '../../../infra/prismaErrors'
import { deepMerge } from '../../../shared/objects'
import {
  findPropertyByPublicId,
  findPropertyWithAuctionsByPublicId,
  updatePropertyByIdVersionStatus
} from '../../../dao/property.dao'
import {
  findLatestAuctionBySourceListingId,
  updateAuctionById
} from '../../../dao/auction.dao'
import {
  findLatestApprovedCandidateForProperty,
  updateIngestionCandidateByIdAndVersion
} from '../../../dao/ingestionCandidate.dao'
import {
  selectCurrentAuction,
  type AuctionVisibilityInput
} from '../../catalogue/auctionVisibility'
import { assertRecordMaterializable } from '../../catalogue/catalogueCompleteness'
import {
  auctionUpdateDataFromRecord,
  propertyUpdateDataFromRecord
} from '../../catalogue/catalogueMaterialization'
import { recordAuditEvent } from '../../audit/audit.service'
import {
  buildRecordForRevalidation,
  effectiveData,
  normalizedBaseForCandidate
} from '../candidates/candidateEffectiveData'
import { syncCatalogueWorkflow } from '../catalogue/catalogueWorkflowIndex'

export async function editUnpublishedProperty(
  fastify: FastifyInstance,
  input: {
    publicId: string
    actorUserId: string
    requestId: string
    version: number
    corrections: Record<string, unknown>
  }
) {
  const property = await findPropertyWithAuctionsByPublicId(
    fastify.prisma,
    input.publicId
  )
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }
  if (property.status !== 'DRAFT') {
    throw new ConflictError(
      'Only unpublished properties can be edited directly',
      'PROPERTY_STATE_CONFLICT'
    )
  }
  if (property.version !== input.version) {
    throw new ConflictError('Version conflict', 'VERSION_CONFLICT')
  }

  const candidate = await findLatestApprovedCandidateForProperty(
    fastify.prisma,
    property.id
  )
  if (!candidate) {
    throw new ConflictError(
      'Cannot edit property without a base candidate',
      'MISSING_CANDIDATE'
    )
  }

  const correctedData = deepMerge(
    (candidate.correctedData as Record<string, unknown>) ?? {},
    input.corrections
  )
  const record = buildRecordForRevalidation(
    candidate.rawData,
    candidate.normalizedData,
    correctedData
  )
  assertRecordMaterializable(record)

  await fastify.prisma.$transaction(async (tx) => {
    try {
      await updatePropertyByIdVersionStatus(tx, {
        id: property.id,
        version: input.version,
        status: 'DRAFT',
        data: propertyUpdateDataFromRecord(record, input.actorUserId)
      })
    } catch (error) {
      if (isPrismaRecordNotFoundError(error)) {
        throw new ConflictError('Version conflict', 'VERSION_CONFLICT')
      }
      throw error
    }

    const auctionId = await editedAuctionId(
      tx,
      candidate.linkedSourceListingId,
      property.auctions
    )
    if (auctionId) {
      await updateAuctionById(
        tx,
        auctionId,
        auctionUpdateDataFromRecord(record)
      )
    }

    const saved = await updateIngestionCandidateByIdAndVersion(
      tx,
      candidate.id,
      candidate.version,
      {
        correctedData: correctedData as Prisma.InputJsonValue,
        version: { increment: 1 }
      }
    )
    if (saved.count !== 1) {
      throw new ConflictError('Version conflict', 'VERSION_CONFLICT')
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'PROPERTY_EDITED',
      targetType: 'property',
      targetId: property.id,
      requestId: input.requestId,
      beforeData: { version: property.version },
      afterData: { version: property.version + 1 }
    })
  })

  await syncCatalogueWorkflow(fastify, { propertyId: property.id })

  return { ok: true }
}

/** The auction the edited record describes: the latest of the candidate's listing, else the current one. */
async function editedAuctionId(
  tx: DbClient,
  sourceListingId: string | null,
  auctions: Array<AuctionVisibilityInput & { id: string }>
): Promise<string | null> {
  if (sourceListingId) {
    const latest = await findLatestAuctionBySourceListingId(tx, sourceListingId)
    if (latest) {
      return latest.id
    }
  }
  return selectCurrentAuction(auctions)?.id ?? null
}

export async function getPropertyDraft(
  fastify: FastifyInstance,
  publicId: string
) {
  const property = await findPropertyByPublicId(fastify.prisma, publicId)
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }

  const candidate = await findLatestApprovedCandidateForProperty(
    fastify.prisma,
    property.id
  )
  if (!candidate) {
    throw new NotFoundError('No draft found for property', 'MISSING_DRAFT')
  }
  const base = normalizedBaseForCandidate(
    candidate.rawData,
    candidate.normalizedData
  )
  return effectiveData(base, candidate.correctedData)
}
