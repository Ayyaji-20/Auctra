import type { IngestionCandidate } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import {
  ConflictError,
  UnprocessableEntityError
} from '../../../src/http/errors'
import {
  selectPrimaryCandidate,
  selectQueuedPrimaryCandidate
} from '../../../src/modules/operations/reviewCases/reviewCaseRules'

type TestCandidate = Pick<
  IngestionCandidate,
  'id' | 'observedAt' | 'queueDisposition'
>

function makeCandidate(
  id: string,
  observedAt: string,
  queueDisposition: TestCandidate['queueDisposition']
): TestCandidate {
  return {
    id,
    observedAt: new Date(observedAt),
    queueDisposition
  }
}

describe('selectPrimaryCandidate', () => {
  it('prefers a queued candidate over a newer hidden duplicate', () => {
    const queued = makeCandidate(
      'candidate-a',
      '2026-10-09T10:00:00.000Z',
      'QUEUE'
    )

    const hidden = makeCandidate(
      'candidate-b',
      '2026-10-09T11:00:00.000Z',
      'HIDDEN_DUPLICATE'
    )

    expect(selectPrimaryCandidate([queued, hidden]).id).toBe('candidate-a')
  })

  it('selects the latest candidate when multiple queued candidates exist', () => {
    const older = makeCandidate(
      'candidate-a',
      '2026-10-09T10:00:00.000Z',
      'QUEUE'
    )

    const newer = makeCandidate(
      'candidate-b',
      '2026-10-09T11:00:00.000Z',
      'QUEUE'
    )

    expect(selectPrimaryCandidate([older, newer]).id).toBe('candidate-b')
  })

  it('uses the candidate ID as a deterministic timestamp tie-breaker', () => {
    const first = makeCandidate(
      'candidate-a',
      '2026-10-09T10:00:00.000Z',
      'QUEUE'
    )

    const second = makeCandidate(
      'candidate-b',
      '2026-10-09T10:00:00.000Z',
      'QUEUE'
    )

    expect(selectPrimaryCandidate([first, second]).id).toBe('candidate-b')
  })

  it('rejects a review case containing only hidden duplicates', () => {
    const hidden = makeCandidate(
      'candidate-a',
      '2026-10-09T10:00:00.000Z',
      'HIDDEN_DUPLICATE'
    )

    expect(() => selectPrimaryCandidate([hidden])).toThrowError(
      UnprocessableEntityError
    )
  })
})

describe('selectQueuedPrimaryCandidate', () => {
  it('selects a queued candidate instead of a newer hidden duplicate', () => {
    const queued = makeCandidate(
      'candidate-a',
      '2026-10-09T10:00:00.000Z',
      'QUEUE'
    )

    const hidden = makeCandidate(
      'candidate-b',
      '2026-10-09T11:00:00.000Z',
      'HIDDEN_DUPLICATE'
    )

    expect(selectQueuedPrimaryCandidate([queued, hidden]).id).toBe(
      'candidate-a'
    )
  })

  it('rejects workflow actions when no queued candidate exists', () => {
    const hidden = makeCandidate(
      'candidate-a',
      '2026-10-09T10:00:00.000Z',
      'HIDDEN_DUPLICATE'
    )

    expect(() => selectQueuedPrimaryCandidate([hidden])).toThrowError(
      ConflictError
    )
  })
})
