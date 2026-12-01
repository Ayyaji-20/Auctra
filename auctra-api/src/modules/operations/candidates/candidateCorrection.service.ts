import { Prisma, type AssetClass, type CandidateStatus } from '@prisma/client'
import type { FastifyInstance } from 'fastify'
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError
} from '../../../http/errors'
import { mapValidationErrors } from '../../../lib/validationErrors'
import type { CorrectCandidateBody } from '../../../schemas/candidateCorrection'
import {
  buildRecordForRevalidation,
  computeCorrectionFieldDiff,
  effectiveData,
  normalizedBaseForCandidate
} from './candidateEffectiveData'
import { deepMerge, isPlainObject } from '../../../shared/objects'
import { validateRecord } from '../../ingestion/contracts/v1/record'
import { resolveAssetClass } from '../../ingestion/contracts/v1/common'
import { getOperationsCandidateDetail } from './candidateDetail.service'
import type { OperationsCandidateDetailOut } from '../../../interfaces/operationsCandidate.interface'
import {
  findCandidateForCorrection,
  updateIngestionCandidateByIdAndVersion
} from '../../../dao/ingestionCandidate.dao'
import {
  createCandidateValidationErrors,
  deleteCandidateValidationErrors
} from '../../../dao/candidateValidationError.dao'
import { updateOpenReviewCaseByIdAndVersion } from '../../../dao/reviewCase.dao'
import { recordAuditEvent } from '../../audit/audit.service'
import type { RecordValidationError } from '../../ingestion/contracts/v1/errors'
import { syncReviewCaseSearchIndex } from '../reviewCases/search/reviewCaseSearchSync'
import { assertCandidateEditable } from '../reviewCases/reviewCaseEditGuard'
import { findReviewCaseSubjectsForCycle } from '../../../dao/reviewCaseSubject.dao'

/** Stewards may correct these; approvers may also correct PENDING_APPROVAL. */
const CORRECTABLE_STATUSES: CandidateStatus[] = ['INVALID', 'DRAFT']

export type CorrectCandidateInput = CorrectCandidateBody & {
  candidateId: string
  actorUserId: string
  requestId: string
  canReview?: boolean
  canApprove?: boolean
}

function resolveStatusAfterCorrection(isValid: boolean): CandidateStatus {
  return isValid ? 'DRAFT' : 'INVALID'
}

function toCorrectedDataJson(
  value: Record<string, unknown>
): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue
}

export async function correctOperationsCandidate(
  fastify: FastifyInstance,
  input: CorrectCandidateInput
): Promise<OperationsCandidateDetailOut> {
  const saved = await fastify.prisma.$transaction((tx) =>
    correctOperationsCandidateTransaction(tx, input)
  )
  if (saved.reviewCaseId) {
    await syncReviewCaseSearchIndex(fastify, saved.reviewCaseId, 'upsert')
  }
  return getOperationsCandidateDetail(fastify, saved.candidateId)
}

export async function correctOperationsCandidateTransaction(
  tx: Prisma.TransactionClient,
  input: CorrectCandidateInput,
  options: {
    reviewCaseVersion?: number
    fieldSelections?: Prisma.InputJsonObject
    requireValid?: boolean
  } = {}
) {
  const candidate = await findCandidateForCorrection(tx, input.candidateId)

  if (!candidate) {
    throw new NotFoundError(
      'Ingestion candidate not found',
      'CANDIDATE_NOT_FOUND'
    )
  }

  const capabilities = {
    canReview: Boolean(input.canReview),
    canApprove: Boolean(input.canApprove)
  }
  if (
    candidate.reviewCase &&
    options.fieldSelections === undefined &&
    (
      await findReviewCaseSubjectsForCycle(
        tx,
        candidate.reviewCase.id,
        candidate.reviewCase.approvalCycle
      )
    ).length
  ) {
    throw new ConflictError(
      'Use the paired workspace to save subject corrections',
      'REVIEW_CASE_PAIRED_WORKSPACE_REQUIRED'
    )
  }
  assertCandidateEditable(
    candidate.status,
    capabilities,
    candidate.reviewCase?.awaitingPublishAt
  )

  const canCorrectPending =
    candidate.status === 'PENDING_APPROVAL' && capabilities.canApprove

  if (!canCorrectPending && !CORRECTABLE_STATUSES.includes(candidate.status)) {
    throw new ConflictError(
      'Candidate cannot be corrected in its current state',
      'CANDIDATE_STATE_CONFLICT'
    )
  }

  if (candidate.version !== input.version) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }
  if (
    options.reviewCaseVersion !== undefined &&
    candidate.reviewCase?.version !== options.reviewCaseVersion
  ) {
    throw new ConflictError('Review case version conflict', 'VERSION_CONFLICT')
  }

  const existingCorrected = isPlainObject(candidate.correctedData)
    ? candidate.correctedData
    : {}
  const mergedCorrected = deepMerge(existingCorrected, input.corrections)

  const normalizedBase = normalizedBaseForCandidate(
    candidate.rawData,
    candidate.normalizedData
  )

  const beforeEffective = effectiveData(normalizedBase, candidate.correctedData)
  const afterEffective = effectiveData(normalizedBase, mergedCorrected)
  const fieldChanges = computeCorrectionFieldDiff(
    beforeEffective,
    afterEffective
  )

  const recordForValidation = buildRecordForRevalidation(
    candidate.rawData,
    candidate.normalizedData,
    mergedCorrected
  )
  const validationResult = validateRecord(recordForValidation)
  if (options.requireValid && validationResult.status !== 'VALID') {
    throw new UnprocessableEntityError(
      'Corrections are invalid',
      'CANDIDATE_INVALID',
      mapValidationErrors(
        validationResult.errors.map((error) => ({
          fieldPath: error.path,
          code: error.code,
          message: error.message
        }))
      )
    )
  }
  const nextStatus = canCorrectPending
    ? candidate.status
    : resolveStatusAfterCorrection(validationResult.status === 'VALID')

  const beforeData = {
    version: candidate.version,
    status: candidate.status,
    correctedData: candidate.correctedData
  }

  await persistCandidateCorrection(tx, {
    candidate,
    version: input.version,
    actorUserId: input.actorUserId,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null,
    mergedCorrected: toCorrectedDataJson(mergedCorrected),
    nextStatus,
    assetClass: resolveAssetClass(
      afterEffective.assetClass ?? candidate.assetClass
    ),
    validationErrors: validationResult.errors,
    beforeData,
    afterData: {
      version: candidate.version + 1,
      status: nextStatus,
      fieldChanges
    } as Prisma.InputJsonValue,
    caseFieldSelections: options.fieldSelections
  })
  return {
    candidateId: candidate.id,
    reviewCaseId: candidate.reviewCase?.id ?? null
  }
}

type CorrectionCandidate = {
  id: string
  version: number
  reviewCase: { id: string; status: string; version: number } | null
}

// Persist corrections, validation and case selections in the caller's transaction.
async function persistCandidateCorrection(
  tx: Prisma.TransactionClient,
  input: {
    candidate: CorrectionCandidate
    version: number
    actorUserId: string
    requestId: string
    reasonCode: string
    reasonNote?: string | null
    mergedCorrected: Prisma.InputJsonValue
    nextStatus: CandidateStatus
    assetClass: AssetClass
    validationErrors: RecordValidationError[]
    beforeData: Prisma.InputJsonValue
    afterData: Prisma.InputJsonValue
    caseFieldSelections?: Prisma.InputJsonObject
  }
): Promise<void> {
  const updated = await updateIngestionCandidateByIdAndVersion(
    tx,
    input.candidate.id,
    input.version,
    {
      correctedData: input.mergedCorrected,
      status: input.nextStatus,
      assetClass: input.assetClass,
      version: { increment: 1 }
    }
  )

  if (updated.count === 0) {
    throw new ConflictError('Candidate version conflict', 'VERSION_CONFLICT')
  }

  await deleteCandidateValidationErrors(tx, input.candidate.id)

  if (input.validationErrors.length > 0) {
    await createCandidateValidationErrors(
      tx,
      input.validationErrors.map((error) => ({
        candidateId: input.candidate.id,
        fieldPath: error.path,
        code: error.code,
        message: error.message
      }))
    )
  }

  if (input.candidate.reviewCase?.status === 'OPEN') {
    const invalidated = await updateOpenReviewCaseByIdAndVersion(
      tx,
      input.candidate.reviewCase.id,
      input.candidate.reviewCase.version,
      {
        fieldSelections: input.caseFieldSelections ?? Prisma.DbNull,
        version: { increment: 1 }
      }
    )
    if (invalidated.count !== 1) {
      throw new ConflictError(
        'Review case version conflict',
        'VERSION_CONFLICT'
      )
    }

    await recordAuditEvent(tx, {
      actorType: 'HUMAN',
      actorUserId: input.actorUserId,
      action: input.caseFieldSelections
        ? 'REVIEW_CASE_DRAFT_UPDATED'
        : 'REVIEW_CASE_DRAFT_INVALIDATED',
      targetType: 'review_case',
      targetId: input.candidate.reviewCase.id,
      requestId: input.requestId,
      afterData: {
        candidateId: input.candidate.id,
        fieldSelectionsCleared: !input.caseFieldSelections,
        ...(input.caseFieldSelections
          ? { fieldSelections: input.caseFieldSelections }
          : {})
      }
    })
  }

  await recordAuditEvent(tx, {
    actorType: 'HUMAN',
    actorUserId: input.actorUserId,
    action: 'CANDIDATE_CORRECTED',
    targetType: 'ingestion_candidate',
    targetId: input.candidate.id,
    requestId: input.requestId,
    reasonCode: input.reasonCode,
    reasonNote: input.reasonNote ?? null,
    beforeData: input.beforeData,
    afterData: input.afterData
  })
}
