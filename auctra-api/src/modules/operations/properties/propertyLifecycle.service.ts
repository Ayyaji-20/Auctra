/**
 * Property visibility is DRAFT (internal), ACTIVE (live), or ARCHIVED (retired).
 * Publish, unpublish, and archive live here. Do not add a fourth status.
 */
import type { FastifyInstance } from 'fastify'
import type {
  Auction,
  Prisma,
  Property,
  PropertyDocument,
  PropertyStatus,
  SourceListing
} from '@prisma/client'
import type { PropertyPublicationOut } from '../../../interfaces/publication.interface'
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError
} from '../../../http/errors'
import type { DbClient } from '../../../infra/db'
import { isPlainObject } from '../../../shared/objects'
import {
  findPropertyById,
  findPropertyByIdOrThrow,
  findPropertyStatusById,
  findPropertyWithLifecycleRelations,
  updatePropertyByIdVersionStatuses
} from '../../../dao/property.dao'
import { recordAuditEvent } from '../../audit/audit.service'
import {
  getLatestPublicationAudit,
  publicationAuditMatchesRequest
} from '../../audit/auditQuery.service'
import { syncCatalogueWorkflow } from '../catalogue/catalogueWorkflowIndex'
import { assertPropertyPublishable } from './propertyPublishGuards'
import {
  findAwaitingPublishReviewCase,
  lockReviewCaseForApproval
} from '../../../dao/reviewCase.dao'
import { lockPropertyForPublication } from '../../../dao/propertyPairPublication.dao'
import { assertMaterializedPairPublishable } from './pairCatalogueBinding'
import { syncReviewCaseSearchIndex } from '../reviewCases/search/reviewCaseSearchSync'
import {
  applyAwaitingUpdateTransaction,
  sendBackAwaitingUpdate
} from './propertyUpdatePublish.service'
import { findCityLocation } from '../../discovery/locationSlug'

export type PublishPropertyInput = {
  propertyId: string
  actorUserId: string
  requestId: string
  version: number
  reviewCase?: { id: string; version: number }
}

export type UnpublishPropertyInput = PublishPropertyInput & {
  reasonCode: string
  reasonNote?: string
}

export type ArchivePropertyInput = {
  propertyId: string
  actorUserId: string
  requestId: string
  version: number
  reason: string
}

export type ArchivedPropertyOut = {
  propertyId: string
  publicId: string
  status: 'ARCHIVED'
  version: number
  archivedAt: string
  archiveReason: string
}

export async function isPropertyPublic(
  db: DbClient,
  propertyId: string
): Promise<boolean> {
  const property = await findPropertyStatusById(db, propertyId)
  return property?.status === 'ACTIVE'
}

// Publish the approved pair and any waiting update in one transaction.
export async function publishProperty(
  fastify: FastifyInstance,
  input: PublishPropertyInput
): Promise<PropertyPublicationOut> {
  const result = await fastify.prisma.$transaction(async (tx) => {
    const waiting = await findAwaitingPublishReviewCase(tx, input.propertyId)
    if (waiting) await lockReviewCaseForApproval(tx, waiting.id)
    await lockPropertyForPublication(tx, input.propertyId)
    let property = await loadPropertyOrThrow(tx, input.propertyId)
    const current = await findAwaitingPublishReviewCase(tx, property.id)
    if (current?.id !== waiting?.id || current?.version !== waiting?.version)
      throw new ConflictError('Waiting update changed', 'VERSION_CONFLICT')
    if (
      property.version !== input.version ||
      (property.status === 'ACTIVE' && !current)
    ) {
      const replay =
        property.status === 'ACTIVE' && !current
          ? await replayIfMatching(tx, {
              property,
              action: 'PROPERTY_PUBLISHED',
              version: input.version,
              reviewCase: input.reviewCase
            })
          : null
      if (replay) return { property, reviewCaseId: null }
      throw new ConflictError('Property version conflict', 'VERSION_CONFLICT')
    }
    if (current) {
      await applyAwaitingUpdateTransaction(tx, current.id, input)
      property = await loadPropertyOrThrow(tx, property.id)
    }
    const pair = await assertMaterializedPairPublishable(tx, property.id)
    if (
      pair &&
      (input.reviewCase?.id !== pair.reviewCaseId ||
        input.reviewCase.version !==
          (current?.version ?? pair.reviewCaseVersion))
    )
      throw new ConflictError(
        'The paired publication review context is missing or changed',
        'REVIEW_CASE_PUBLICATION_CONTEXT_CONFLICT'
      )
    if (pair || property.status !== 'ACTIVE')
      assertPropertyPublishable({
        property: {
          ...property,
          status: property.status === 'ACTIVE' ? 'DRAFT' : property.status
        },
        listings: pair
          ? property.listings.filter((item) => item.id === pair.sourceListingId)
          : property.listings,
        auctions: pair
          ? property.auctions.filter((item) => item.id === pair.auctionId)
          : property.auctions,
        documents: property.documents
      })
    // A live property's update is recorded once, as PROPERTY_UPDATE_PUBLISHED;
    // publishedAt keeps the first publication.
    const live = property.status === 'ACTIVE'
    // Resolve canonical locationId if not already set
    let locationIdToSet = property.locationId
    if (!locationIdToSet && property.city) {
      const matchedLocation = await findCityLocation(tx, property.city)
      if (matchedLocation) {
        locationIdToSet = matchedLocation.id
      }
    }

    const published = await transitionProperty(tx, {
      propertyId: property.id,
      version: property.version,
      expectedStatuses: live ? ['ACTIVE'] : ['DRAFT'],
      data: live
        ? {
            status: 'ACTIVE',
            updatedById: input.actorUserId,
            ...(locationIdToSet && !property.locationId
              ? { locationId: locationIdToSet }
              : {})
          }
        : {
            status: 'ACTIVE',
            publishedAt: new Date(),
            publishedById: input.actorUserId,
            unpublishedAt: null,
            unpublishedById: null,
            unpublishReason: null,
            updatedById: input.actorUserId,
            ...(locationIdToSet ? { locationId: locationIdToSet } : {})
          }
    })
    if (!live)
      await recordAuditEvent(tx, {
        actorType: 'HUMAN',
        actorUserId: input.actorUserId,
        action: 'PROPERTY_PUBLISHED',
        targetType: 'property',
        targetId: property.id,
        requestId: input.requestId,
        afterData: {
          requestVersion: input.version,
          status: 'ACTIVE',
          publicSnapshotVersion: published.publicSnapshotVersion,
          publicId: property.publicId,
          ...(pair
            ? {
                reviewCaseId: pair.reviewCaseId,
                reviewCaseVersion: current?.version ?? pair.reviewCaseVersion,
                auctionId: pair.auctionId,
                publicationPair: pair.publicationPair
              }
            : {})
        }
      })
    return {
      property: await loadPropertyOrThrow(tx, published.id),
      reviewCaseId: current?.id ?? null
    }
  })
  if (result.reviewCaseId)
    await syncReviewCaseSearchIndex(fastify, result.reviewCaseId, 'upsert')
  await syncCatalogueWorkflow(fastify, { propertyId: result.property.id })
  return toPublicationOut(result.property)
}

export async function unpublishProperty(
  fastify: FastifyInstance,
  input: UnpublishPropertyInput
): Promise<PropertyPublicationOut> {
  const property = await loadPropertyOrThrow(fastify.prisma, input.propertyId)

  if (property.status === 'DRAFT') {
    const replay = await replayIfMatching(fastify.prisma, {
      property,
      action: 'PROPERTY_UNPUBLISHED',
      version: input.version,
      reasonCode: input.reasonCode
    })
    if (replay) {
      return replay
    }
    throw new ConflictError('Property version conflict', 'VERSION_CONFLICT')
  }

  if (property.status !== 'ACTIVE') {
    throw new ConflictError(
      'Property is not published',
      'PUBLICATION_STATE_CONFLICT'
    )
  }

  if (property.version !== input.version) {
    throw new ConflictError('Property version conflict', 'VERSION_CONFLICT')
  }

  await fastify.prisma.$transaction(async (tx) => {
    const unpublished = await transitionProperty(tx, {
      propertyId: property.id,
      version: input.version,
      expectedStatuses: ['ACTIVE'],
      data: {
        status: 'DRAFT',
        unpublishedAt: new Date(),
        unpublishedById: input.actorUserId,
        unpublishReason: input.reasonCode,
        updatedById: input.actorUserId
      }
    })
    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'PROPERTY_UNPUBLISHED',
      targetType: 'property',
      targetId: property.id,
      requestId: input.requestId,
      afterData: {
        requestVersion: input.version,
        status: 'DRAFT',
        publicSnapshotVersion: unpublished.publicSnapshotVersion,
        publicId: property.publicId,
        reasonCode: input.reasonCode
      },
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote ?? null
    })
  })

  await syncCatalogueWorkflow(fastify, { propertyId: property.id })
  return toPublicationOut(
    await loadPropertyOrThrow(fastify.prisma, input.propertyId)
  )
}

export async function archiveProperty(
  fastify: FastifyInstance,
  input: ArchivePropertyInput
): Promise<ArchivedPropertyOut> {
  const property = await findPropertyById(fastify.prisma, input.propertyId)
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }
  if (property.status === 'ARCHIVED') {
    throw new UnprocessableEntityError(
      'Property is already archived',
      'PROPERTY_STATE_CONFLICT'
    )
  }
  if (property.version !== input.version) {
    throw new ConflictError('Property version conflict', 'VERSION_CONFLICT')
  }

  const archivedAt = new Date()
  const wasLive = property.status === 'ACTIVE'
  const updated = await fastify.prisma.$transaction(async (tx) => {
    const row = await transitionProperty(tx, {
      propertyId: property.id,
      version: input.version,
      expectedStatuses: ['DRAFT', 'ACTIVE'],
      data: {
        status: 'ARCHIVED',
        archivedAt,
        archiveReason: input.reason,
        archivedById: input.actorUserId,
        updatedById: input.actorUserId,
        unpublishedAt: wasLive ? archivedAt : property.unpublishedAt,
        unpublishedById: wasLive ? input.actorUserId : property.unpublishedById,
        unpublishReason: wasLive
          ? 'OPERATOR_DECISION'
          : property.unpublishReason
      }
    })
    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'PROPERTY_ARCHIVED',
      targetType: 'property',
      targetId: property.id,
      requestId: input.requestId,
      beforeData: { status: property.status, version: property.version },
      afterData: {
        status: 'ARCHIVED',
        archivedAt: archivedAt.toISOString(),
        archiveReason: input.reason,
        publicId: property.publicId
      },
      reasonNote: input.reason
    })
    return row
  })

  await syncCatalogueWorkflow(fastify, { propertyId: property.id })
  return {
    propertyId: updated.id,
    publicId: updated.publicId,
    status: 'ARCHIVED',
    version: updated.version,
    archivedAt: updated.archivedAt!.toISOString(),
    archiveReason: updated.archiveReason!
  }
}

export async function sendBackPropertyUpdate(
  fastify: FastifyInstance,
  input: PublishPropertyInput & { note: string }
): Promise<PropertyPublicationOut> {
  await sendBackAwaitingUpdate(fastify, input)
  return toPublicationOut(
    await loadPropertyOrThrow(fastify.prisma, input.propertyId)
  )
}

type LoadedProperty = Property & {
  listings: SourceListing[]
  auctions: Auction[]
  documents: PropertyDocument[]
}

async function loadPropertyOrThrow(
  db: DbClient,
  propertyId: string
): Promise<LoadedProperty> {
  const property = await findPropertyWithLifecycleRelations(db, propertyId)
  if (!property) {
    throw new NotFoundError('Property not found', 'PROPERTY_NOT_FOUND')
  }
  return property
}

function toPublicationOut(property: Property): PropertyPublicationOut {
  return {
    propertyId: property.id,
    publicId: property.publicId,
    status: property.status,
    version: property.version,
    publicSnapshotVersion: property.publicSnapshotVersion,
    publishedAt: property.publishedAt?.toISOString() ?? null,
    unpublishedAt: property.unpublishedAt?.toISOString() ?? null,
    reason: property.unpublishReason
  }
}

async function replayIfMatching(
  prisma: DbClient,
  input: {
    property: LoadedProperty
    action: 'PROPERTY_PUBLISHED' | 'PROPERTY_UNPUBLISHED'
    version: number
    reasonCode?: string
    reviewCase?: { id: string; version: number }
  }
): Promise<PropertyPublicationOut | null> {
  const audit = await getLatestPublicationAudit(
    prisma,
    input.property.id,
    input.action
  )
  if (
    !audit ||
    !publicationAuditMatchesRequest(audit, {
      action: input.action,
      version: input.version,
      reasonCode: input.reasonCode
    })
  ) {
    return null
  }
  if (
    isPlainObject(audit.afterData) &&
    'publicationPair' in audit.afterData &&
    (input.reviewCase?.id !== audit.afterData.reviewCaseId ||
      input.reviewCase?.version !== audit.afterData.reviewCaseVersion)
  )
    return null
  return toPublicationOut(input.property)
}

async function transitionProperty(
  tx: Prisma.TransactionClient,
  input: {
    propertyId: string
    version: number
    expectedStatuses: PropertyStatus[]
    data: Prisma.PropertyUncheckedUpdateManyInput
  }
): Promise<Property> {
  const updated = await updatePropertyByIdVersionStatuses(tx, {
    id: input.propertyId,
    version: input.version,
    expectedStatuses: input.expectedStatuses,
    data: {
      ...input.data,
      version: { increment: 1 },
      publicSnapshotVersion: { increment: 1 }
    }
  })
  if (updated.count === 0) {
    throw new ConflictError('Property version conflict', 'VERSION_CONFLICT')
  }
  return findPropertyByIdOrThrow(tx, input.propertyId)
}
