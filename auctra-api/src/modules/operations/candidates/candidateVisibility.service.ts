import {
  prepareWorkspaceMediaEdit,
  finishWorkspaceMediaEdit
} from '../reviewCases/approval/workspaceMediaEdits'
import type { Prisma } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import { ConflictError, NotFoundError } from '../../../http/errors'
import { isPlainObject } from '../../../shared/objects'
import { recordAuditEvent } from '../../audit/audit.service'
import {
  findCandidateForCorrection,
  updateIngestionCandidateByIdAndVersion
} from '../../../dao/ingestionCandidate.dao'
import { updateAssetUploadsDeletedByRecordChecksum } from '../../../dao/ingestionAssetUpload.dao'
import { getOperationsCandidateDetail } from './candidateDetail.service'
import type { OperationsCandidateDetailOut } from '../../../interfaces/operationsCandidate.interface'
import {
  persistableDocumentsFromUnknown,
  approvalPreviewSource
} from '../reviewCases/approval/approvalDocuments'
import { assertCandidateEditable } from '../reviewCases/reviewCaseEditGuard'
import { syncReviewCaseSearchIndex } from '../reviewCases/search/reviewCaseSearchSync'

export type SetCandidateDocumentVisibilityInput = {
  candidateId: string
  checksumSha256: string
  version: number
  isDeleted: boolean
  actorUserId: string
  requestId: string
  canReview?: boolean
  canApprove?: boolean
}

function withDocumentHidden(
  value: unknown,
  checksumSha256: string,
  hidden: boolean
): Prisma.InputJsonValue {
  if (!isPlainObject(value)) {
    return {}
  }
  const documents = Array.isArray(value.documents)
    ? value.documents.map((entry) => {
        if (!isPlainObject(entry) || entry.checksumSha256 !== checksumSha256) {
          return entry
        }
        return { ...entry, hidden }
      })
    : value.documents
  return { ...value, documents } as Prisma.InputJsonValue
}

/** Soft-hides or restores a document on the candidate, and on the upload row when one exists. */
export async function setCandidateDocumentVisibility(
  fastify: FastifyInstance,
  input: SetCandidateDocumentVisibilityInput
): Promise<OperationsCandidateDetailOut> {
  const candidate = await findCandidateForCorrection(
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

  const documents = persistableDocumentsFromUnknown(
    approvalPreviewSource(candidate.normalizedData, candidate.rawData)
  )
  const onRecord = documents.some(
    (document) => document.checksumSha256 === input.checksumSha256
  )
  if (!onRecord) {
    throw new NotFoundError(
      'Document checksum is not on this candidate',
      'DOCUMENT_NOT_FOUND'
    )
  }

  await fastify.prisma.$transaction(async (tx) => {
    const mediaContext = await prepareWorkspaceMediaEdit(
      tx,
      candidate.reviewCase?.id ?? null,
      input
    )
    await updateAssetUploadsDeletedByRecordChecksum(
      tx,
      { recordKey: candidate.recordKey, checksumSha256: input.checksumSha256 },
      input.isDeleted
    )

    const candidateUpdated = await updateIngestionCandidateByIdAndVersion(
      tx,
      candidate.id,
      input.version,
      {
        version: { increment: 1 },
        rawData: withDocumentHidden(
          candidate.rawData,
          input.checksumSha256,
          input.isDeleted
        ),
        normalizedData: withDocumentHidden(
          candidate.normalizedData,
          input.checksumSha256,
          input.isDeleted
        )
      }
    )
    if (candidateUpdated.count === 0) {
      throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: input.isDeleted
        ? 'CANDIDATE_DOCUMENT_HIDDEN'
        : 'CANDIDATE_DOCUMENT_RESTORED',
      targetType: 'ingestion_candidate',
      targetId: candidate.id,
      requestId: input.requestId,
      afterData: {
        checksumSha256: input.checksumSha256,
        isDeleted: input.isDeleted,
        version: candidate.version + 1
      }
    })
    await finishWorkspaceMediaEdit(tx, mediaContext)
  })

  if (candidate.reviewCase?.id) {
    await syncReviewCaseSearchIndex(fastify, candidate.reviewCase.id, 'upsert')
  }

  return getOperationsCandidateDetail(fastify, candidate.id)
}
