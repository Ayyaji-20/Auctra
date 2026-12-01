import {
  prepareWorkspaceMediaEdit,
  finishWorkspaceMediaEdit
} from '../reviewCases/approval/workspaceMediaEdits'
import { Prisma, type IngestionAssetKind } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { env } from '../../../config/env'
import {
  findOperationsCandidateDetail,
  updateIngestionCandidateByIdAndVersion
} from '../../../dao/ingestionCandidate.dao'
import {
  findAssetUploadById,
  updateIngestionAssetUploadById,
  upsertIngestionAssetUploadByStorage
} from '../../../dao/ingestionAssetUpload.dao'
import { findReviewCaseAwaitingPublishAt } from '../../../dao/reviewCase.dao'
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError
} from '../../../http/errors'
import { isPlainObject } from '../../../shared/objects'
import {
  createPresignedPutUrl,
  ensureS3BucketExists,
  headObjectByteSize
} from '../../../infra/s3'
import { recordAuditEvent } from '../../audit/audit.service'
import type { PersistableDocumentMetadata } from '../../ingestion/contracts/v1/document'
import {
  buildIngestionAssetUploadExpiresAt,
  isAllowedIngestionAssetMimeType,
  maxBytesForIngestionAssetKind
} from '../../ingestion/ingestionAsset.constants'
import { buildIngestionAssetStorageKey } from '../../ingestion/ingestionAssetKey.service'
import type {
  CandidateDocumentCompleteBody,
  CandidateDocumentUploadUrlBody
} from '../../../schemas/candidateDocumentUpload'
import { getOperationsCandidateDetail } from './candidateDetail.service'
import type { OperationsCandidateDetailOut } from '../../../interfaces/operationsCandidate.interface'
import {
  persistableDocumentsFromUnknown,
  approvalPreviewSource
} from '../reviewCases/approval/approvalDocuments'
import { assertCandidateEditable } from '../reviewCases/reviewCaseEditGuard'
import { syncReviewCaseSearchIndex } from '../reviewCases/search/reviewCaseSearchSync'

export type CandidateDocumentUploadInput = {
  candidateId: string
  actorUserId: string
  requestId: string
  canReview?: boolean
  canApprove?: boolean
}

function assertUploadLimits(body: CandidateDocumentUploadUrlBody) {
  const maxBytes = maxBytesForIngestionAssetKind(body.assetKind)
  if (body.byteSize > maxBytes) {
    throw new UnprocessableEntityError(
      `byteSize exceeds ${maxBytes} bytes for ${body.assetKind}`,
      'ASSET_TOO_LARGE'
    )
  }
  if (!isAllowedIngestionAssetMimeType(body.assetKind, body.mimeType)) {
    throw new UnprocessableEntityError(
      `mimeType is not allowed for ${body.assetKind}`,
      'ASSET_MIME_NOT_ALLOWED'
    )
  }
}

function documentTypeForAssetKind(assetKind: IngestionAssetKind): string {
  return assetKind === 'PHOTO' ? 'PHOTO' : 'OTHER'
}

function appendDocument(
  normalizedData: unknown,
  document: PersistableDocumentMetadata
): Record<string, unknown> {
  const base = isPlainObject(normalizedData) ? { ...normalizedData } : {}
  const existing = persistableDocumentsFromUnknown(base)
  if (
    existing.some((entry) => entry.checksumSha256 === document.checksumSha256)
  ) {
    throw new ConflictError(
      'Document checksum is already on this candidate',
      'DOCUMENT_ALREADY_EXISTS'
    )
  }
  return {
    ...base,
    documents: [...existing, document]
  }
}

async function loadEditableCandidate(
  fastify: FastifyInstance,
  input: CandidateDocumentUploadInput & { version: number }
) {
  const candidate = await findOperationsCandidateDetail(
    fastify.prisma,
    input.candidateId
  )
  if (!candidate) {
    throw new NotFoundError(
      'Ingestion candidate not found',
      'CANDIDATE_NOT_FOUND'
    )
  }
  assertCandidateEditable(
    candidate.status,
    {
      canReview: Boolean(input.canReview),
      canApprove: Boolean(input.canApprove)
    },
    candidate.reviewCase?.awaitingPublishAt
  )
  if (candidate.version !== input.version) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }
  return candidate
}

export async function mintCandidateDocumentUploadUrl(
  fastify: FastifyInstance,
  input: CandidateDocumentUploadInput,
  body: CandidateDocumentUploadUrlBody
) {
  assertUploadLimits(body)
  const candidate = await loadEditableCandidate(fastify, {
    ...input,
    version: body.version
  })

  const sourceCode = candidate.batch.crawlRun.source.code
  const crawlRunId = candidate.batch.crawlRun.id
  const scraperId = candidate.batch.crawlRun.scraperId

  await ensureS3BucketExists()

  const storageBucket = env.S3_BUCKET
  const storageKey = buildIngestionAssetStorageKey({
    sourceCode,
    recordKey: candidate.recordKey,
    assetKind: body.assetKind,
    originalFilename: body.originalFilename,
    mimeType: body.mimeType
  })

  const expiresAt = buildIngestionAssetUploadExpiresAt(
    env.INGESTION_UPLOAD_URL_TTL_SEC
  )
  const assetId = randomUUID()

  const uploadUrl = await createPresignedPutUrl({
    bucket: storageBucket,
    key: storageKey,
    mimeType: body.mimeType,
    expiresInSec: env.INGESTION_UPLOAD_URL_TTL_SEC
  })

  await upsertIngestionAssetUploadByStorage(fastify.prisma, {
    storageBucket,
    storageKey,
    create: {
      id: assetId,
      crawlRunId,
      scraperId,
      recordKey: candidate.recordKey,
      assetKind: body.assetKind,
      storageBucket,
      storageKey,
      checksumSha256: body.checksumSha256,
      byteSize: BigInt(body.byteSize),
      mimeType: body.mimeType,
      originalFilename: body.originalFilename,
      sourceOrigin: 'ADMIN',
      uploadedByUserId: input.actorUserId,
      status: 'PENDING',
      expiresAt
    },
    update: {
      checksumSha256: body.checksumSha256,
      byteSize: BigInt(body.byteSize),
      mimeType: body.mimeType,
      originalFilename: body.originalFilename,
      sourceOrigin: 'ADMIN',
      uploadedByUserId: input.actorUserId,
      status: 'PENDING',
      completedAt: null,
      expiresAt,
      isDeleted: false
    }
  })

  return {
    assetId,
    storageBucket,
    storageKey,
    uploadUrl,
    uploadMethod: 'PUT' as const,
    uploadHeaders: { 'Content-Type': body.mimeType },
    expiresAt: expiresAt.toISOString()
  }
}

export async function completeCandidateDocumentUpload(
  fastify: FastifyInstance,
  input: CandidateDocumentUploadInput,
  body: CandidateDocumentCompleteBody
): Promise<OperationsCandidateDetailOut> {
  const candidate = await loadEditableCandidate(fastify, {
    ...input,
    version: body.version
  })

  const asset = await findAssetUploadById(fastify.prisma, body.assetId)
  if (!asset || asset.recordKey !== candidate.recordKey) {
    throw new NotFoundError('Ingestion asset not found', 'ASSET_NOT_FOUND')
  }
  if (asset.sourceOrigin !== 'ADMIN') {
    throw new ConflictError(
      'Asset was not minted for admin upload',
      'ASSET_ORIGIN_CONFLICT'
    )
  }

  if (body.checksumSha256 && body.checksumSha256 !== asset.checksumSha256) {
    throw new UnprocessableEntityError(
      'checksumSha256 does not match the minted upload',
      'ASSET_CHECKSUM_MISMATCH'
    )
  }

  const objectByteSize = await headObjectByteSize(
    asset.storageBucket,
    asset.storageKey
  )
  if (objectByteSize === null) {
    throw new UnprocessableEntityError(
      'Uploaded object was not found in storage',
      'ASSET_OBJECT_NOT_FOUND'
    )
  }

  const expectedByteSize = body.byteSize ?? Number(asset.byteSize)
  if (objectByteSize !== expectedByteSize) {
    throw new UnprocessableEntityError(
      'Uploaded object size does not match the declared byteSize',
      'ASSET_BYTE_SIZE_MISMATCH'
    )
  }

  const document: PersistableDocumentMetadata = {
    documentType: documentTypeForAssetKind(asset.assetKind),
    sourceOrigin: 'ADMIN',
    originalFilename: asset.originalFilename,
    mimeType: asset.mimeType,
    checksumSha256: asset.checksumSha256,
    storageBucket: asset.storageBucket,
    storageKey: asset.storageKey,
    byteSize: objectByteSize
  }

  const normalizedBase = persistableDocumentsFromUnknown(
    approvalPreviewSource(candidate.normalizedData, candidate.rawData)
  ).length
    ? candidate.normalizedData
    : isPlainObject(candidate.rawData)
      ? candidate.rawData
      : candidate.normalizedData

  const nextNormalized = appendDocument(normalizedBase, document)
  const completedAt = new Date()

  await fastify.prisma.$transaction(async (tx) => {
    const mediaContext = await prepareWorkspaceMediaEdit(
      tx,
      candidate.reviewCaseId,
      input
    )
    if (candidate.reviewCaseId) {
      const reviewCase = await findReviewCaseAwaitingPublishAt(
        tx,
        candidate.reviewCaseId
      )
      if (reviewCase?.awaitingPublishAt) {
        throw new ConflictError(
          'Review case cannot be edited while awaiting publish',
          'REVIEW_CASE_AWAITING_PUBLISH'
        )
      }
    }

    await updateIngestionAssetUploadById(tx, asset.id, {
      status: 'COMPLETED',
      completedAt,
      byteSize: BigInt(objectByteSize)
    })

    const candidateUpdated = await updateIngestionCandidateByIdAndVersion(
      tx,
      candidate.id,
      body.version,
      {
        normalizedData: nextNormalized as Prisma.InputJsonValue,
        version: { increment: 1 }
      }
    )
    if (candidateUpdated.count === 0) {
      throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: 'CANDIDATE_DOCUMENT_UPLOADED',
      targetType: 'ingestion_candidate',
      targetId: candidate.id,
      requestId: input.requestId,
      afterData: {
        checksumSha256: asset.checksumSha256,
        assetKind: asset.assetKind,
        version: candidate.version + 1
      }
    })
    await finishWorkspaceMediaEdit(tx, mediaContext)
  })

  if (candidate.reviewCaseId) {
    await syncReviewCaseSearchIndex(fastify, candidate.reviewCaseId, 'upsert')
  }

  return getOperationsCandidateDetail(fastify, candidate.id)
}
