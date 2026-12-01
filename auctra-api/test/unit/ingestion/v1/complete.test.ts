import { describe, expect, it } from 'vitest'
import { parseCompleteRunRequest } from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixtureById } from './helpers'

describe('ingestion contract v1 complete run validation', () => {
  it('accepts partial inventory completion fixtures', () => {
    const payload = loadFixtureById('complete.partial-inventory')
    expect(parseCompleteRunRequest(payload)).toEqual({
      ok: true,
      data: payload
    })
  })

  it('accepts inventory-complete fixtures', () => {
    const payload = loadFixtureById('complete.inventory-complete')
    expect(parseCompleteRunRequest(payload)).toEqual({
      ok: true,
      data: payload
    })
  })
})
