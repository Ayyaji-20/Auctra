import type { Prisma } from '@prisma/client'
import type { ObservationResolution } from './catalogue.interface'
import type { IngestionRecord } from '../modules/ingestion/contracts/v1/record'

export type ReviewCaseAttachmentInput = {
  candidateId: string
  sourceId: string
  record: IngestionRecord
  resolution: ObservationResolution
  linkedPropertyId: string | null
  identityHash: string | null
  contentHash: string | null
  scraperId: string
  requestId: string
  crossSource?: boolean
}

export type ReviewCaseAttachmentResult = {
  reviewCaseId: string | null
  queueDisposition: 'QUEUE' | 'HIDDEN_DUPLICATE' | 'RESOLVED'
}

export type ReviewCaseAttachmentHandler = (
  tx: Prisma.TransactionClient,
  input: ReviewCaseAttachmentInput
) => Promise<ReviewCaseAttachmentResult>
