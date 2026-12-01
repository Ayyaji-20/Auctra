import type { DocumentReviewStatus } from '@prisma/client'
import { BadRequestError } from '../../../../http/errors'
import { isPlainObject } from '../../../../shared/objects'
import { presignGetUrlOrNull } from '../../../../infra/s3'
import type { DbClient } from '../../../../infra/db'
import { findDeletedChecksums } from '../../../../dao/ingestionAssetUpload.dao'
import {
  parsePersistableDocumentMetadata,
  type PersistableDocumentMetadata
} from '../../../ingestion/contracts/v1/document'
import type { IngestionRecord } from '../../../ingestion/contracts/v1/record'
import type {
  ApprovalDocumentDecision,
  ApprovalDocumentPreviewOut
} from '../../../../schemas/approvalDocuments'

export type { ApprovalDocumentPreviewOut }

export function defaultDocumentIsPublic(documentType: string): boolean {
  const normalized = documentType.trim().toUpperCase()
  return normalized === 'PHOTO' || normalized === 'DOCUMENT'
}

export function persistableDocumentsFromUnknown(
  value: unknown
): PersistableDocumentMetadata[] {
  if (!isPlainObject(value) || !Array.isArray(value.documents)) {
    return []
  }
  const documents: PersistableDocumentMetadata[] = []
  for (const entry of value.documents) {
    const parsed = parsePersistableDocumentMetadata(entry)
    if (parsed) {
      documents.push(parsed)
    }
  }
  return documents
}

export function documentDecisionMap(
  decisions: ApprovalDocumentDecision[] | undefined
): Map<string, boolean> {
  const mapped = new Map<string, boolean>()
  for (const decision of decisions ?? []) {
    mapped.set(decision.checksumSha256, decision.isPublic)
  }
  return mapped
}

export function resolveDocumentIsPublic(
  documentType: string,
  checksumSha256: string,
  decisions: Map<string, boolean>
): boolean {
  if (decisions.has(checksumSha256)) {
    return decisions.get(checksumSha256)!
  }
  return defaultDocumentIsPublic(documentType)
}

export function approvalReviewFields(isPublic: boolean): {
  reviewStatus: DocumentReviewStatus
  isPublic: boolean
} {
  return { reviewStatus: 'APPROVED', isPublic }
}

export function approvalPreviewSource(
  normalized: unknown,
  raw: unknown
): unknown {
  if (persistableDocumentsFromUnknown(normalized).length > 0) {
    return normalized
  }
  return raw
}

export function documentsForApprovalPersist(
  documents: PersistableDocumentMetadata[],
  sourceListingId: string,
  decisions: ApprovalDocumentDecision[] | undefined,
  deletedChecksums: Set<string> = new Set()
): Array<
  PersistableDocumentMetadata & {
    sourceListingId: string
    reviewStatus: DocumentReviewStatus
    isPublic: boolean
  }
> {
  const decisionMap = documentDecisionMap(decisions)
  return documents
    .filter(
      (document) =>
        !deletedChecksums.has(document.checksumSha256) &&
        document.hidden !== true
    )
    .map((document) => ({
      ...document,
      sourceListingId,
      ...approvalReviewFields(
        resolveDocumentIsPublic(
          document.documentType,
          document.checksumSha256,
          decisionMap
        )
      )
    }))
}

export function assertDocumentDecisionsMatch(
  record: IngestionRecord,
  decisions: ApprovalDocumentDecision[] | undefined
): void {
  if (!decisions || decisions.length === 0) {
    return
  }
  const known = new Set(
    persistableDocumentsFromUnknown(record).map(
      (document) => document.checksumSha256
    )
  )
  const seen = new Set<string>()
  for (const decision of decisions) {
    if (seen.has(decision.checksumSha256)) {
      throw new BadRequestError(
        'Duplicate document checksum in approval decisions',
        'INVALID_REQUEST_BODY'
      )
    }
    seen.add(decision.checksumSha256)
    if (!known.has(decision.checksumSha256)) {
      throw new BadRequestError(
        'Document checksum is not on this record',
        'INVALID_REQUEST_BODY'
      )
    }
  }
}

export async function buildApprovalDocumentPreviews(
  value: unknown,
  options: { db?: DbClient; recordKey?: string } = {}
): Promise<ApprovalDocumentPreviewOut[]> {
  const documents = persistableDocumentsFromUnknown(value)
  const deleted =
    options.db && options.recordKey
      ? await findDeletedChecksums(
          options.db,
          options.recordKey,
          documents.map((document) => document.checksumSha256)
        )
      : new Set<string>()
  const visible = documents.filter(
    (document) =>
      !deleted.has(document.checksumSha256) && document.hidden !== true
  )
  return Promise.all(
    visible.map(async (document) => {
      const url = await presignGetUrlOrNull({
        bucket: document.storageBucket,
        key: document.storageKey
      })
      const sourceOrigin = document.sourceOrigin ?? 'SCRAPED'
      return {
        checksumSha256: document.checksumSha256,
        ...(document.sourceReferences
          ? { sourceReferences: document.sourceReferences }
          : {}),
        documentType: document.documentType,
        originalFilename: document.originalFilename,
        mimeType: document.mimeType,
        byteSize: String(document.byteSize),
        defaultIsPublic: defaultDocumentIsPublic(document.documentType),
        sourceOrigin,
        sourceLabel: sourceOrigin === 'ADMIN' ? 'Uploaded' : 'Scraped',
        url
      }
    })
  )
}
