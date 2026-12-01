import { describe, expect, it, vi } from 'vitest'
import {
  resolveCaseHasPossibleDuplicateWithPartners,
  syncReviewCaseSearchIndex
} from '../../../src/modules/operations/reviewCases/search/reviewCaseSearchSync'

vi.mock(
  '../../../src/modules/operations/reviewCases/reviewCaseDuplicate.service',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../../src/modules/operations/reviewCases/reviewCaseDuplicate.service')
    >()),
    findReviewCaseDuplicates: vi
      .fn()
      .mockImplementation(async (_prisma, reviewCase) => {
        if (reviewCase.id === 'case-2548') {
          return {
            hasPossibleDuplicate: true,
            matchedCases: [{ id: 'case-2508', hasPossibleDuplicate: false }],
            caseMatches: [{ reviewCaseId: 'case-2508' }],
            propertyMatches: []
          }
        }
        if (reviewCase.id === 'case-2508') {
          return {
            hasPossibleDuplicate: true,
            matchedCases: [{ id: 'case-2548', hasPossibleDuplicate: true }],
            caseMatches: [{ reviewCaseId: 'case-2548' }],
            propertyMatches: []
          }
        }
        return {
          hasPossibleDuplicate: false,
          matchedCases: [],
          caseMatches: [],
          propertyMatches: []
        }
      })
  })
)

vi.mock('../../../src/dao/reviewCase.dao', () => ({
  findManyReviewCases: vi.fn().mockImplementation(async (_prisma, filter) => {
    if (filter.id === 'case-2548') {
      return [
        {
          id: 'case-2548',
          referenceNumber: 2548,
          reviewSubjectKey: 'key-2548',
          caseType: 'SINGLE_PROPERTY_CREATION',
          status: 'OPEN',
          catalogueActionIntent: 'CREATE',
          canonicalPropertyId: null,
          recrawlReset: false,
          version: 1,
          openedAt: new Date(),
          closedAt: null,
          hasPossibleDuplicate: false,
          approvalCycle: 1,
          candidates: [],
          approvalSteps: []
        }
      ]
    }
    if (filter.id === 'case-2508') {
      return [
        {
          id: 'case-2508',
          referenceNumber: 2508,
          reviewSubjectKey: 'key-2508',
          caseType: 'SINGLE_PROPERTY_CREATION',
          status: 'OPEN',
          catalogueActionIntent: 'CREATE',
          canonicalPropertyId: null,
          recrawlReset: false,
          version: 1,
          openedAt: new Date(),
          closedAt: null,
          hasPossibleDuplicate: false,
          approvalCycle: 1,
          candidates: [],
          approvalSteps: []
        }
      ]
    }
    return []
  }),
  updateReviewCaseById: vi.fn().mockResolvedValue({}),
  updateManyReviewCases: vi.fn().mockResolvedValue({ count: 1 })
}))

vi.mock(
  '../../../src/modules/operations/reviewCases/search/reviewCaseSearchProjection.service',
  () => ({
    deleteReviewCaseDocument: vi.fn().mockResolvedValue(undefined),
    upsertReviewCaseDocument: vi.fn().mockResolvedValue(undefined)
  })
)

describe('resolveCaseHasPossibleDuplicateWithPartners', () => {
  it('extracts matched partner review case IDs excluding the current case', async () => {
    const mockPrisma = {} as any
    const result = await resolveCaseHasPossibleDuplicateWithPartners(
      mockPrisma,
      {
        id: 'case-2548',
        propertyFingerprint: null,
        canonicalPropertyId: null,
        hasPossibleDuplicate: false
      },
      null
    )

    expect(result.hasPossibleDuplicate).toBe(true)
    expect(result.matchedCaseIds).toEqual(['case-2508'])
  })
})

describe('syncReviewCaseSearchIndex reciprocal sync', () => {
  it('indexes the target case and reciprocally syncs matched duplicate partner cases', async () => {
    const mockPrisma = {} as any

    const { upsertReviewCaseDocument } =
      await import('../../../src/modules/operations/reviewCases/search/reviewCaseSearchProjection.service')

    const mockFastify = {
      prisma: mockPrisma,
      elasticsearch: {} as any,
      log: { warn: vi.fn() }
    } as any

    await syncReviewCaseSearchIndex(mockFastify, 'case-2548', 'upsert')

    // Expect both cases to have been upserted into Elasticsearch
    const upsertMock = vi.mocked(upsertReviewCaseDocument)
    expect(upsertMock).toHaveBeenCalledTimes(2)

    const indexedIds = upsertMock.mock.calls.map(([_, doc]) => doc.reviewCaseId)
    expect(indexedIds).toContain('case-2548')
    expect(indexedIds).toContain('case-2508')
  })
})
