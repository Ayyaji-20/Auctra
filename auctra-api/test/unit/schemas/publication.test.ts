import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { publicationActionBodySchema } from '../../../src/schemas/publication'

describe('publicationActionBodySchema', () => {
  it('accepts a strict versioned review-case context for paired publication', () => {
    const body = {
      action: 'PUBLISH',
      version: 1,
      reviewCase: { id: randomUUID(), version: 5 }
    }
    expect(publicationActionBodySchema.parse(body)).toEqual(body)
  })
  it.each([
    null,
    {},
    { id: 'wrong', version: 1 },
    { version: 1 },
    { id: randomUUID(), version: 0 },
    { id: randomUUID(), version: '1' },
    { id: randomUUID(), version: 1, approve: true }
  ])('rejects malformed publication context %j', (reviewCase) => {
    expect(
      publicationActionBodySchema.safeParse({
        action: 'PUBLISH',
        version: 1,
        reviewCase
      }).success
    ).toBe(false)
  })
  it('accepts canonical PUBLISH', () => {
    expect(
      publicationActionBodySchema.parse({ action: 'PUBLISH', version: 1 })
    ).toEqual({ action: 'PUBLISH', version: 1 })
  })

  it('uppercases a correctly spelled action', () => {
    expect(
      publicationActionBodySchema.parse({ action: 'publish', version: 1 })
    ).toEqual({ action: 'PUBLISH', version: 1 })
    expect(
      publicationActionBodySchema.parse({ action: 'Publish', version: 1 })
    ).toEqual({ action: 'PUBLISH', version: 1 })
  })

  it('uppercases UNPUBLISH and reasonCode when spelling is correct', () => {
    expect(
      publicationActionBodySchema.parse({
        action: 'unpublish',
        version: 2,
        reasonCode: 'operator_decision'
      })
    ).toEqual({
      action: 'UNPUBLISH',
      version: 2,
      reasonCode: 'OPERATOR_DECISION'
    })
  })

  it('rejects a misspelled action', () => {
    expect(() =>
      publicationActionBodySchema.parse({ action: 'PUBLISHH', version: 1 })
    ).toThrow()
    expect(() =>
      publicationActionBodySchema.parse({ action: 'ARCHIVE', version: 1 })
    ).toThrow()
  })
})
