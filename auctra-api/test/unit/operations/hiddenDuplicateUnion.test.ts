import { describe, expect, it } from 'vitest'
import { buildContributionsFromCandidates } from '../../../src/modules/operations/reviewCases/reviewCaseQuery.service'
import { reviewCaseHasUnresolvedConflicts } from '../../../src/modules/operations/reviewCases/reviewCaseViewModel.service'

import type { CandidateQueueDisposition } from '@prisma/client'

function candidate(input: {
  id: string
  queueDisposition: CandidateQueueDisposition
  title: string
  documents?: Array<Record<string, unknown>>
}) {
  return {
    id: input.id,
    observedAt: new Date('2026-09-25T03:04:16.475Z'),
    queueDisposition: input.queueDisposition,
    rawData: {
      property: { title: input.title, address: { city: 'Bengaluru' } },
      auction: { bankName: 'Union Bank' },
      documents: input.documents
    },
    normalizedData: {
      property: { title: input.title, address: { city: 'Bengaluru' } },
      auction: { bankName: 'Union Bank' },
      documents: input.documents
    },
    correctedData: null,
    batch: {
      crawlRun: {
        sourceId: 'source-1',
        source: { code: 'BAANKNET' }
      }
    }
  }
}

describe('buildContributionsFromCandidates', () => {
  it('ignores HIDDEN_DUPLICATE candidates when building the union', () => {
    const contributions = buildContributionsFromCandidates([
      candidate({
        id: 'queued',
        queueDisposition: 'QUEUE',
        title: 'Same title',
        documents: [
          {
            checksumSha256: 'abc',
            storageKey: 'ingestion/a.pdf'
          }
        ]
      }),
      candidate({
        id: 'hidden',
        queueDisposition: 'HIDDEN_DUPLICATE',
        title: 'Same title',
        documents: [
          {
            checksumSha256: 'abc',
            storageKey: 'ingestion/b.pdf'
          }
        ]
      })
    ])

    expect(contributions).toHaveLength(1)
    expect(contributions[0]?.candidateId).toBe('queued')
  })

  it('keeps a resolved candidate when the review has been rejected', () => {
    const contributions = buildContributionsFromCandidates([
      candidate({
        id: 'resolved',
        queueDisposition: 'RESOLVED',
        title: '396 sq feet Flat for sale in Kalyan, Thane'
      }),
      candidate({
        id: 'hidden',
        queueDisposition: 'HIDDEN_DUPLICATE',
        title: 'Duplicate title'
      })
    ])

    expect(contributions).toHaveLength(1)
    expect(contributions[0]?.candidateId).toBe('resolved')
    expect(contributions[0]?.effective.property?.title).toBe(
      '396 sq feet Flat for sale in Kalyan, Thane'
    )
  })

  it('prefers the queued candidate over an older resolved one', () => {
    const contributions = buildContributionsFromCandidates([
      candidate({
        id: 'resolved',
        queueDisposition: 'RESOLVED',
        title: 'Old title'
      }),
      candidate({
        id: 'queued',
        queueDisposition: 'QUEUE',
        title: 'Current title'
      })
    ])

    expect(contributions.map((item) => item.candidateId)).toEqual(['queued'])
  })
})

describe('reviewCaseHasUnresolvedConflicts', () => {
  it('does not flag conflicts from a hidden duplicate re-observation', () => {
    const hasConflicts = reviewCaseHasUnresolvedConflicts(
      {
        fieldSelections: {},
        candidates: [
          candidate({
            id: 'queued',
            queueDisposition: 'QUEUE',
            title: 'Flat B-107',
            documents: [
              {
                checksumSha256: 'abc',
                storageKey: 'ingestion/notice-a.pdf'
              }
            ]
          }),
          candidate({
            id: 'hidden',
            queueDisposition: 'HIDDEN_DUPLICATE',
            title: 'Flat B-107',
            documents: [
              {
                checksumSha256: 'abc',
                storageKey: 'ingestion/notice-b.pdf'
              }
            ]
          })
        ]
      },
      null
    )

    expect(hasConflicts).toBe(false)
  })

  it('still flags conflicts across two queued contributions', () => {
    const hasConflicts = reviewCaseHasUnresolvedConflicts(
      {
        fieldSelections: {},
        candidates: [
          candidate({
            id: 'a',
            queueDisposition: 'QUEUE',
            title: 'Title A'
          }),
          candidate({
            id: 'b',
            queueDisposition: 'QUEUE',
            title: 'Title B'
          })
        ]
      },
      null
    )

    expect(hasConflicts).toBe(true)
  })
})
