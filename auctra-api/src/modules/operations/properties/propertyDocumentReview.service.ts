import type { FastifyInstance } from 'fastify'
import { ConflictError, NotFoundError } from '../../../http/errors'
import type { PropertyDocumentReviewBody } from '../../../schemas/propertyDocumentReview'
import {
  findPropertyDocumentById,
  findPropertyDocumentReviewProjection,
  updatePropertyDocumentByIdAndVersion
} from '../../../dao/propertyDocument.dao'
import { recordAuditEvent } from '../../audit/audit.service'

export async function reviewPropertyDocument(
  fastify: FastifyInstance,
  input: {
    documentId: string
    actorUserId: string
    requestId: string
    body: PropertyDocumentReviewBody
  }
) {
  const existing = await findPropertyDocumentById(
    fastify.prisma,
    input.documentId
  )
  if (!existing) {
    throw new NotFoundError('Property document not found', 'DOCUMENT_NOT_FOUND')
  }

  await fastify.prisma.$transaction(async (tx) => {
    const updated = await updatePropertyDocumentByIdAndVersion(
      tx,
      input.documentId,
      input.body.version,
      input.body.decision === 'APPROVE'
        ? {
            reviewStatus: 'APPROVED',
            isPublic: input.body.isPublic,
            rejectedAt: null,
            rejectedById: null,
            rejectionReason: null,
            updatedById: input.actorUserId,
            version: { increment: 1 }
          }
        : {
            reviewStatus: 'REJECTED',
            isPublic: false,
            rejectedAt: new Date(),
            rejectedById: input.actorUserId,
            rejectionReason: input.body.reason,
            updatedById: input.actorUserId,
            version: { increment: 1 }
          }
    )
    if (updated.count === 0) {
      throw new ConflictError('Document version conflict', 'VERSION_CONFLICT')
    }
    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action:
        input.body.decision === 'APPROVE'
          ? 'PROPERTY_DOCUMENT_APPROVED'
          : 'PROPERTY_DOCUMENT_REJECTED',
      targetType: 'property_document',
      targetId: input.documentId,
      requestId: input.requestId,
      beforeData: {
        reviewStatus: existing.reviewStatus,
        isPublic: existing.isPublic,
        version: existing.version
      },
      afterData: {
        reviewStatus:
          input.body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        isPublic:
          input.body.decision === 'APPROVE' ? input.body.isPublic : false,
        version: existing.version + 1
      },
      reasonNote:
        input.body.decision === 'REJECT' ? input.body.reason : undefined
    })
  })

  const document = await findPropertyDocumentReviewProjection(
    fastify.prisma,
    input.documentId
  )
  return document
}
