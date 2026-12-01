import type { Prisma } from '@prisma/client'
import type { DbClient } from '../../infra/db'
import { ConflictError } from '../../http/errors'
import {
  createPropertyDocument,
  findPropertyDocumentByStorage,
  updatePropertyDocumentById
} from '../../dao/propertyDocument.dao'
import type { IngestionRecord } from '../ingestion/contracts/v1/record'
import {
  documentSourceReferencesSchema,
  documentSourceReferenceSchema,
  parsePersistableDocumentMetadata,
  type PersistableDocumentMetadata
} from '../ingestion/contracts/v1/document'

function mergedSourceReferences(existing: unknown, incoming: unknown) {
  const next = documentSourceReferencesSchema.safeParse(incoming)
  const unique = new Map<
    string,
    NonNullable<PersistableDocumentMetadata['sourceReferences']>[number]
  >()
  for (const reference of [
    ...(Array.isArray(existing)
      ? existing.flatMap((value) => {
          const parsed = documentSourceReferenceSchema.safeParse(value)
          return parsed.success ? [parsed.data] : []
        })
      : []),
    ...(next.success ? next.data : [])
  ]) {
    const key = JSON.stringify([
      reference.subjectScope,
      reference.subjectScope === 'AUCTION' ? reference.sourceAuctionId : null,
      reference.sourceDocumentId
    ])
    unique.set(key, reference)
  }
  return [...unique.values()]
}

export function resolvePersistedIsPrimary(
  incoming: boolean | null | undefined,
  existing: boolean | null | undefined
): boolean | null {
  if (incoming !== undefined) {
    return incoming
  }
  return existing ?? null
}

export type DocumentMetadataInput = PersistableDocumentMetadata & {
  sourceListingId?: string | null
  reviewStatus?: 'PENDING' | 'APPROVED' | 'REJECTED'
  isPublic?: boolean
}

export function extractDocumentMetadata(
  record: IngestionRecord
): DocumentMetadataInput[] {
  if (!Array.isArray(record.documents)) {
    return []
  }

  const documents: DocumentMetadataInput[] = []

  for (const entry of record.documents) {
    const parsed = parsePersistableDocumentMetadata(entry)
    if (!parsed) {
      continue
    }

    documents.push(parsed)
  }

  return documents
}

function propertyDocumentCreateData(input: {
  propertyId: string
  actorUserId: string
  document: DocumentMetadataInput
  isPrimary: boolean | null
}): Prisma.PropertyDocumentCreateInput {
  return {
    property: { connect: { id: input.propertyId } },
    ...(input.document.sourceListingId
      ? { sourceListing: { connect: { id: input.document.sourceListingId } } }
      : {}),
    ...(input.document.sourceReferences?.length
      ? { sourceReferences: input.document.sourceReferences }
      : {}),
    documentType: input.document.documentType,
    originalFilename: input.document.originalFilename,
    mimeType: input.document.mimeType,
    byteSize: BigInt(input.document.byteSize),
    checksumSha256: input.document.checksumSha256,
    storageBucket: input.document.storageBucket,
    storageKey: input.document.storageKey,
    ...(input.document.reviewStatus
      ? { reviewStatus: input.document.reviewStatus }
      : {}),
    ...(input.document.isPublic !== undefined
      ? { isPublic: input.document.isPublic }
      : {}),
    isPrimary: input.isPrimary,
    createdBy: { connect: { id: input.actorUserId } },
    updatedBy: { connect: { id: input.actorUserId } }
  }
}

export async function persistPropertyDocuments(
  tx: DbClient,
  input: {
    propertyId: string
    actorUserId: string
    documents: DocumentMetadataInput[]
  }
): Promise<number> {
  let created = 0

  for (const document of input.documents) {
    const existing = await findPropertyDocumentByStorage(
      tx,
      document.storageBucket,
      document.storageKey
    )

    const isPrimary = resolvePersistedIsPrimary(
      document.isPrimary,
      existing?.isPrimary
    )
    if (existing) {
      if (existing.propertyId !== input.propertyId) {
        throw new ConflictError(
          'Document storage belongs to another property',
          'DOCUMENT_PROPERTY_MISMATCH'
        )
      }
      await updatePropertyDocumentById(tx, existing.id, {
        isPrimary,
        ...(document.sourceReferences?.length
          ? {
              sourceReferences: mergedSourceReferences(
                existing.sourceReferences,
                document.sourceReferences
              )
            }
          : {}),
        ...(document.reviewStatus
          ? { reviewStatus: document.reviewStatus }
          : {}),
        ...(document.isPublic !== undefined
          ? { isPublic: document.isPublic }
          : {})
      })
      continue
    }

    await createPropertyDocument(
      tx,
      propertyDocumentCreateData({
        propertyId: input.propertyId,
        actorUserId: input.actorUserId,
        document,
        isPrimary
      })
    )
    created += 1
  }

  return created
}
