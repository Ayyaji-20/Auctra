import { describe, expect, it } from 'vitest'
import { storedNewsletterCriterionFilterSchema } from '../../../src/schemas/newsletter'

describe('storedNewsletterCriterionFilterSchema', () => {
  it('keeps known filters and drops unknown keys from older rows', () => {
    const parsed = storedNewsletterCriterionFilterSchema.parse({
      city: 'Mumbai',
      reservePriceMax: '5000000',
      legacyField: 'ignored'
    })
    expect(parsed).toEqual({ city: 'Mumbai', reservePriceMax: 5_000_000 })
  })

  it('rejects stored filters with the wrong types', () => {
    const result = storedNewsletterCriterionFilterSchema.safeParse({
      rooms: 'many'
    })
    expect(result.success).toBe(false)
  })
})
