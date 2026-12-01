import type { FastifyInstance } from 'fastify'
import {
  countOpenReviewCases,
  findOldestOpenReviewCaseOpenedAt,
  findOpenReviewCaseCandidateCounts
} from '../../dao/reviewCase.dao'
import { countQueuedPendingReviewCandidates } from '../../dao/ingestionCandidate.dao'

export type WorkflowMetricsOut = {
  openReviewCaseCount: number
  pendingCandidateCount: number
  oldestOpenCaseAgeSeconds: number | null
  groupingConfidence: {
    singleContributionCases: number
    multiContributionCases: number
  }
}

export async function getWorkflowMetrics(
  fastify: FastifyInstance
): Promise<WorkflowMetricsOut> {
  const [
    openReviewCaseCount,
    pendingCandidateCount,
    oldestOpenCase,
    openCases
  ] = await Promise.all([
    countOpenReviewCases(fastify.prisma),
    countQueuedPendingReviewCandidates(fastify.prisma),
    findOldestOpenReviewCaseOpenedAt(fastify.prisma),
    findOpenReviewCaseCandidateCounts(fastify.prisma)
  ])

  const singleContributionCases = openCases.filter(
    (reviewCase) => reviewCase._count.candidates === 1
  ).length
  const multiContributionCases = openCases.length - singleContributionCases

  const oldestOpenCaseAgeSeconds = oldestOpenCase
    ? Math.max(
        0,
        Math.floor((Date.now() - oldestOpenCase.openedAt.getTime()) / 1000)
      )
    : null

  return {
    openReviewCaseCount,
    pendingCandidateCount,
    oldestOpenCaseAgeSeconds,
    groupingConfidence: {
      singleContributionCases,
      multiContributionCases
    }
  }
}
