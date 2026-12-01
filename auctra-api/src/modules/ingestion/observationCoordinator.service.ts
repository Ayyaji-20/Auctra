import type { FastifyInstance } from 'fastify'
import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import {
  findCandidateReviewCaseId,
  findUnobservedValidCandidatesForBatch
} from '../../dao/ingestionCandidate.dao'
import { attachCandidateToReviewCase } from '../operations/reviewCases/intake/reviewCaseIntake.service'
import { ingestionRecordSchema } from './contracts/v1/record'
import {
  processObservation,
  type ProcessObservationInput
} from '../catalogue/sourceListingObservation.service'
import { syncReviewCaseSearchIndex } from '../operations/reviewCases/search/reviewCaseSearchSync'
import { isPrismaUniqueConstraintError } from '../../infra/prismaErrors'

export function observationRequestId(
  idempotencyKey: string,
  recordKey: string
): string {
  return createHash('sha256')
    .update(`${idempotencyKey}:${recordKey}`)
    .digest('hex')
}

/** Processes observation for an accepted candidate within an isolated transaction. */
export async function processAcceptedObservation(
  tx: Prisma.TransactionClient,
  input: ProcessObservationInput
) {
  return processObservation(tx, input, {
    attachReviewCase: attachCandidateToReviewCase
  })
}

export async function driveUnobservedBatchObservations(
  fastify: FastifyInstance,
  input: {
    crawlRunId: string
    batchId: string
    scraperId: string
    idempotencyKey: string
  }
): Promise<void> {
  const candidates = await findUnobservedValidCandidatesForBatch(
    fastify.prisma,
    input.crawlRunId,
    input.batchId
  )

  for (const candidate of candidates) {
    const parsed = ingestionRecordSchema.safeParse(candidate.rawData)
    if (!parsed.success) {
      continue
    }

    const observation = {
      sourceId: candidate.batch.crawlRun.sourceId,
      scraperId: input.scraperId,
      candidateId: candidate.id,
      record: parsed.data,
      requestId: observationRequestId(
        input.idempotencyKey,
        parsed.data.recordKey
      )
    }
    const observe = () =>
      fastify.prisma.$transaction((tx) =>
        processAcceptedObservation(tx, observation)
      )
    try {
      await observe()
    } catch (error) {
      // A parallel batch opened the same review case first; Postgres aborted this
      // transaction. A fresh attempt sees that case and attaches to it.
      if (!isPrismaUniqueConstraintError(error)) {
        throw error
      }
      await observe()
    }

    const reviewCaseId = await findCandidateReviewCaseId(
      fastify.prisma,
      candidate.id
    )
    if (reviewCaseId) {
      await syncReviewCaseSearchIndex(fastify, reviewCaseId, 'upsert')
    }
  }
}
