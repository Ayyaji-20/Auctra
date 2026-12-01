import type { CrawlRunStatusValue } from './crawlRun.interface'

export type SafeValidationErrorOut = {
  code: string
  path: string
  message: string
}

export type PaginatedItems<T> = {
  items: T[]
  nextCursor: string | null
}

export type CrawlRunListItemOut = {
  crawlRunId: string
  clientRunId: string
  sourceId: string
  sourceCode: string
  scraperId: string
  scraperCode: string
  mode: string
  status: CrawlRunStatusValue
  isComplete: boolean
  lastAcceptedSequence: number
  receivedCount: number
  validCount: number
  invalidCount: number
  startedAt: string
  endedAt: string | null
  lastBatchAt: string | null
  failureCode: string | null
}

export type CrawlRunReconciliationOut = {
  batchCount: number
  candidateCount: number
  countersMatch: boolean
  discoveredCount: number | null
  locallyRejectedCount: number | null
}

export type CrawlRunDetailOut = {
  crawlRunId: string
  clientRunId: string
  contractVersion: string
  scraperVersion: string | null
  sourceId: string
  sourceCode: string
  scraperId: string
  scraperCode: string
  mode: string
  status: CrawlRunStatusValue
  isComplete: boolean
  lastAcceptedSequence: number
  receivedCount: number
  validCount: number
  invalidCount: number
  startedAt: string
  endedAt: string | null
  lastBatchAt: string | null
  failureCode: string | null
  failureSummary: string | null
  scope: unknown
  limits: {
    maxBatchRecords: number
    maxBodyBytes: number
  }
  reconciliation: CrawlRunReconciliationOut
}

export type BatchListItemOut = {
  batchId: string
  sequence: number
  recordCount: number
  validCount: number
  invalidCount: number
  createdAt: string
}

export type BatchRecordOutcomeOut = {
  recordKey: string
  status: 'VALID' | 'INVALID'
  errors: SafeValidationErrorOut[]
  workflowStatus: string
}

export type BatchDetailOut = BatchListItemOut & {
  results: BatchRecordOutcomeOut[]
}

export type CandidateSummaryOut = {
  candidateId: string
  batchId: string
  sequence: number
  recordKey: string
  sourceRecordId: string | null
  sourceUrl: string
  observedAt: string
  status: string
  errorCount: number
  errors: SafeValidationErrorOut[]
}

export type ListCrawlRunsFilters = {
  sourceId?: string
  scraperId?: string
  status?: CrawlRunStatusValue
  startedAfter?: Date
  startedBefore?: Date
}

export type ListCandidatesFilters = {
  status?:
    | 'VALID'
    | 'INVALID'
    | 'DRAFT'
    | 'PENDING_APPROVAL'
    | 'APPROVED'
    | 'REJECTED'
    | 'DUPLICATE'
  recordKeyPrefix?: string
}
