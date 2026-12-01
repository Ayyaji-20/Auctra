import { describe, it, expect, vi } from 'vitest'
import {
  getReviewCaseNavigation,
  listReviewCases
} from '../../../src/modules/operations/reviewCases/reviewCaseQuery.service'

describe('getReviewCaseNavigation', () => {
  it('answers 503 when Elasticsearch is unavailable instead of an unfiltered position', async () => {
    const fastifyMock = {
      prisma: {
        reviewCase: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'case-current',
            referenceNumber: BigInt(935),
            openedAt: new Date('2026-10-06T10:00:00Z'),
            status: 'OPEN'
          })
        }
      },
      elasticsearch: {
        count: vi.fn().mockRejectedValue(new Error('ES unavailable')),
        search: vi.fn().mockRejectedValue(new Error('ES unavailable'))
      }
    }

    await expect(
      getReviewCaseNavigation(fastifyMock as any, 'case-current', {
        status: 'OPEN'
      })
    ).rejects.toMatchObject({ statusCode: 503, code: 'SEARCH_UNAVAILABLE' })
  })

  it('positions target chronologically within the active queue using the queue total (e.g. 5 of 2516)', async () => {
    const fastifyMock = {
      prisma: {
        reviewCase: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'case-needs-correction',
            referenceNumber: BigInt(2508),
            openedAt: new Date('2026-10-10T12:00:00Z'),
            status: 'OPEN'
          })
        }
      },
      elasticsearch: {
        count: vi
          .fn()
          .mockResolvedValueOnce({ count: 2516 }) // total in clean review queue
          .mockResolvedValueOnce({ count: 4 }), // beforeCount: 4 cases opened before this one
        search: vi
          .fn()
          .mockResolvedValueOnce({
            hits: {
              hits: [
                {
                  _id: 'case-4',
                  _source: {
                    reviewCaseId: 'case-4',
                    reviewReference: 'REV-002509'
                  }
                }
              ]
            }
          })
          .mockResolvedValueOnce({
            hits: {
              hits: [
                {
                  _id: 'case-6',
                  _source: {
                    reviewCaseId: 'case-6',
                    reviewReference: 'REV-002507'
                  }
                }
              ]
            }
          })
      }
    }

    const nav = await getReviewCaseNavigation(
      fastifyMock as any,
      'case-needs-correction',
      {
        status: 'OPEN',
        primaryCandidateStatus: 'DRAFT',
        hasRequestedChanges: false
      }
    )

    expect(nav.current).toBe(5)
    expect(nav.total).toBe(2516)
    expect(nav.previous).toEqual({
      reviewCaseId: 'case-4',
      reviewReference: 'REV-002509'
    })
    expect(nav.next).toEqual({
      reviewCaseId: 'case-6',
      reviewReference: 'REV-002507'
    })
  })

  it('uses Elasticsearch when available and target matches query', async () => {
    const fastifyMock = {
      prisma: {
        reviewCase: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'case-10',
            referenceNumber: BigInt(2456),
            openedAt: new Date('2026-10-10T12:00:00Z'),
            status: 'OPEN'
          })
        }
      },
      elasticsearch: {
        count: vi
          .fn()
          .mockResolvedValueOnce({ count: 2516 }) // total count
          .mockResolvedValueOnce({ count: 9 }), // beforeCount
        search: vi
          .fn()
          .mockResolvedValueOnce({
            hits: {
              hits: [
                {
                  _id: 'case-9',
                  _source: {
                    reviewCaseId: 'case-9',
                    reviewReference: 'REV-002457'
                  }
                }
              ]
            }
          })
          .mockResolvedValueOnce({
            hits: {
              hits: [
                {
                  _id: 'case-11',
                  _source: {
                    reviewCaseId: 'case-11',
                    reviewReference: 'REV-002455'
                  }
                }
              ]
            }
          })
      }
    }

    const nav = await getReviewCaseNavigation(fastifyMock as any, 'case-10', {
      status: 'OPEN'
    })

    expect(nav.current).toBe(10)
    expect(nav.total).toBe(2516)
    expect(nav.previous).toEqual({
      reviewCaseId: 'case-9',
      reviewReference: 'REV-002457'
    })
    expect(nav.next).toEqual({
      reviewCaseId: 'case-11',
      reviewReference: 'REV-002455'
    })
  })
})

describe('listReviewCases', () => {
  it('counts the whole queue exactly instead of stopping at 10,000', async () => {
    const search = vi.fn().mockResolvedValue({
      hits: { total: { value: 25_431, relation: 'eq' }, hits: [] }
    })
    const result = await listReviewCases(
      { elasticsearch: { search } } as any,
      { status: 'OPEN' },
      { limit: 20 }
    )
    expect(search.mock.calls[0]![0].track_total_hits).toBe(true)
    expect(result).toMatchObject({ total: 25_431, totalCapped: false })
  })
})
