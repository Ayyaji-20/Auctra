import type { CandidateContribution } from './candidateUnion'
import {
  effectiveData,
  normalizedBaseForCandidate
} from '../candidates/candidateEffectiveData'

import type { CandidateQueueDisposition } from '@prisma/client'

export type ReviewCaseContributionCandidate = {
  id: string
  observedAt: Date
  queueDisposition: CandidateQueueDisposition
  rawData: unknown
  normalizedData: unknown
  correctedData: unknown
  batch: { crawlRun: { sourceId: string; source: { code: string } } }
}

/**
 * Queued candidates form the draft. After a reject or approval none stay queued,
 * so the resolved record is shown instead. Hidden duplicates stay out either way.
 */
export function buildContributionsFromCandidates(
  candidates: ReviewCaseContributionCandidate[]
): CandidateContribution[] {
  const visible = candidates.filter(
    (candidate) => candidate.queueDisposition !== 'HIDDEN_DUPLICATE'
  )
  const queued = visible.filter(
    (candidate) => candidate.queueDisposition === 'QUEUE'
  )
  const contributing = queued.length > 0 ? queued : visible
  return contributing.map((candidate) => ({
    candidateId: candidate.id,
    sourceId: candidate.batch.crawlRun.sourceId,
    sourceCode: candidate.batch.crawlRun.source.code,
    observedAt: candidate.observedAt.toISOString(),
    effective: effectiveData(
      normalizedBaseForCandidate(candidate.rawData, candidate.normalizedData),
      candidate.correctedData
    )
  }))
}
