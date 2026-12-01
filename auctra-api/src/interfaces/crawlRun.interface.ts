import type { RunStartResponseData } from './ingestionContracts'
import { V1_LIMITS } from './ingestionContracts'

export type CrawlRunLimits = {
  maxBatchRecords: typeof V1_LIMITS.maxBatchRecords
  maxBodyBytes: typeof V1_LIMITS.maxBodyBytes
}

export type CrawlRunModeValue = 'INVENTORY' | 'TARGETED' | 'DEVELOPMENT'

export type CrawlRunStatusValue =
  'STARTED' | 'RECEIVING' | 'COMPLETED' | 'FAILED'

/** Fields read from `crawl_runs` inside crawlRun.service (no Prisma model import). */
export type CrawlRunRecord = {
  id: string
  clientRunId: string
  contractVersion: string
  scraperVersion: string | null
  runMode: CrawlRunModeValue
  scope: unknown
  status: CrawlRunStatusValue
  isComplete: boolean
  lastSequence: number
  receivedCount: number
  validCount: number
  invalidCount: number
  discoveredCount: number | null
  locallyRejectedCount: number | null
  startedAt: Date
  endedAt: Date | null
  lastBatchAt: Date | null
  failureCode: string | null
  failureSummary: string | null
}

export type CrawlRunStatusOut = {
  crawlRunId: string
  clientRunId: string
  contractVersion: string
  mode: CrawlRunModeValue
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
  limits: CrawlRunLimits
}

export type StartCrawlRunResult = {
  data: RunStartResponseData
  statusCode: 200 | 201
}

export type CloseCrawlRunResult = {
  data: CrawlRunStatusOut
  statusCode: 200
}
