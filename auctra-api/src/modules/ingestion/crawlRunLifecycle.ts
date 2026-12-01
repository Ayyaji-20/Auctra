import type { Prisma } from '@prisma/client'
import { lockCrawlRunRow } from '../../dao/crawlRun.dao'
import { canonicalRequestHash } from '../../shared/canonicalHash'
import { ConflictError, NotFoundError } from '../../http/errors'
import { isPrismaRecordNotFoundError } from '../../infra/prismaErrors'
import { hasBoundedStaleScope } from '../catalogue/staleListingScope'
import type {
  CrawlRunRecord,
  CrawlRunStatusOut
} from '../../interfaces/crawlRun.interface'
import { V1_CONTRACT_VERSION, V1_LIMITS } from './contracts/v1/limits'
import type { CompleteRunRequest } from './contracts/v1/complete'
import type { FailRunRequest } from './contracts/v1/fail'
import type { RunStartRequest } from './contracts/v1/runStart'
import type { RunStartResponseData } from './contracts/v1/runStart'

const OPEN_RUN_STATUSES = new Set<CrawlRunRecord['status']>([
  'STARTED',
  'RECEIVING'
])

export const RUN_LIMITS = {
  maxBatchRecords: V1_LIMITS.maxBatchRecords,
  maxBodyBytes: V1_LIMITS.maxBodyBytes
} as const

export function toRunStartOut(run: CrawlRunRecord): RunStartResponseData {
  return {
    crawlRunId: run.id,
    clientRunId: run.clientRunId,
    contractVersion: run.contractVersion as typeof V1_CONTRACT_VERSION,
    status: 'STARTED',
    lastAcceptedSequence: run.lastSequence,
    limits: RUN_LIMITS
  }
}

export function toStatusOut(run: CrawlRunRecord): CrawlRunStatusOut {
  return {
    crawlRunId: run.id,
    clientRunId: run.clientRunId,
    contractVersion: run.contractVersion,
    mode: run.runMode,
    status: run.status,
    isComplete: run.isComplete,
    lastAcceptedSequence: run.lastSequence,
    receivedCount: run.receivedCount,
    validCount: run.validCount,
    invalidCount: run.invalidCount,
    startedAt: run.startedAt.toISOString(),
    endedAt: run.endedAt?.toISOString() ?? null,
    lastBatchAt: run.lastBatchAt?.toISOString() ?? null,
    failureCode: run.failureCode,
    failureSummary: run.failureSummary,
    limits: RUN_LIMITS
  }
}

export function scopeMatches(
  storedScope: unknown,
  requestScope: RunStartRequest['scope']
) {
  return (
    canonicalRequestHash(storedScope) === canonicalRequestHash(requestScope)
  )
}

export function runMatchesRequest(
  run: CrawlRunRecord,
  request: RunStartRequest
): boolean {
  return (
    run.contractVersion === request.contractVersion &&
    run.runMode === request.mode &&
    scopeMatches(run.scope, request.scope)
  )
}

/** A clientRunId may be retried, but only with the same run parameters. */
export function assertRunMatchesRequest(
  run: CrawlRunRecord,
  request: RunStartRequest
): void {
  if (!runMatchesRequest(run, request)) {
    throw new ConflictError(
      'Client run id was already used with different run parameters',
      'RUN_ID_REUSED'
    )
  }
}

/** Row lock that serialises batch submits and closes on the same run. */
export async function lockCrawlRunMutation(
  tx: Prisma.TransactionClient,
  crawlRunId: string
): Promise<void> {
  try {
    await lockCrawlRunRow(tx, crawlRunId)
  } catch (error) {
    if (isPrismaRecordNotFoundError(error)) {
      throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
    }
    throw error
  }
}

export function isOpenRun(run: Pick<CrawlRunRecord, 'status'>): boolean {
  return OPEN_RUN_STATUSES.has(run.status)
}

export function hasPageLimit(scope: unknown): boolean {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    'pageLimit' in scope &&
    (scope as { pageLimit?: unknown }).pageLimit != null
  )
}

export function assertCompletenessAllowed(
  run: CrawlRunRecord,
  isComplete: boolean
) {
  if (!isComplete) {
    return
  }
  if (run.runMode === 'DEVELOPMENT') {
    throw new ConflictError(
      'isComplete is not allowed for DEVELOPMENT runs',
      'RUN_STATE_CONFLICT'
    )
  }
  if (run.runMode === 'INVENTORY' && hasPageLimit(run.scope)) {
    throw new ConflictError(
      'isComplete is not allowed when an INVENTORY run scope has a page limit',
      'RUN_STATE_CONFLICT'
    )
  }
}

export function shouldEvaluateStaleOnComplete(
  run: Pick<CrawlRunRecord, 'runMode' | 'isComplete' | 'scope'> & {
    discoveredCount?: number | null
  }
): boolean {
  // An empty listing (e.g. a source outage) must not mark the whole scope stale.
  return (
    run.runMode === 'INVENTORY' &&
    run.isComplete &&
    run.discoveredCount !== 0 &&
    !hasPageLimit(run.scope) &&
    hasBoundedStaleScope(run.scope)
  )
}

export function assertCompleteCoverageReconciles(request: CompleteRunRequest) {
  if (!request.isComplete) {
    return
  }
  const accounted = request.submittedRecordCount + request.locallyRejectedCount
  if (request.discoveredCount !== accounted) {
    throw new ConflictError(
      'Complete inventory counts must reconcile discovered records with submitted and locally rejected counts',
      'RUN_COVERAGE_MISMATCH'
    )
  }
}

export function assertCompleteCounts(
  run: CrawlRunRecord,
  request: CompleteRunRequest
) {
  if (request.lastSequence !== run.lastSequence) {
    throw new ConflictError('Run sequence count mismatch', 'RUN_COUNT_MISMATCH')
  }
  if (request.submittedRecordCount !== run.receivedCount) {
    throw new ConflictError(
      'Submitted record count mismatch',
      'RUN_COUNT_MISMATCH'
    )
  }
}

export function assertFailSequence(
  run: CrawlRunRecord,
  request: FailRunRequest
) {
  if (request.lastAcknowledgedSequence !== run.lastSequence) {
    throw new ConflictError('Run sequence count mismatch', 'RUN_COUNT_MISMATCH')
  }
}

export function completeMatchesTerminal(
  run: CrawlRunRecord,
  request: CompleteRunRequest
): boolean {
  return (
    run.status === 'COMPLETED' &&
    run.lastSequence === request.lastSequence &&
    run.receivedCount === request.submittedRecordCount &&
    run.isComplete === request.isComplete
  )
}

export function failMatchesTerminal(
  run: CrawlRunRecord,
  request: FailRunRequest
): boolean {
  return (
    run.status === 'FAILED' &&
    run.lastSequence === request.lastAcknowledgedSequence &&
    run.failureCode === request.error.code
  )
}

export function assertTerminalCloseCompatible(
  run: CrawlRunRecord,
  closeKind: 'complete' | 'fail'
) {
  if (!isOpenRun(run)) {
    if (closeKind === 'complete' && run.status === 'FAILED') {
      throw new ConflictError('Crawl run already failed', 'RUN_STATE_CONFLICT')
    }
    if (closeKind === 'fail' && run.status === 'COMPLETED') {
      throw new ConflictError(
        'Crawl run already completed',
        'RUN_STATE_CONFLICT'
      )
    }
  }
}
