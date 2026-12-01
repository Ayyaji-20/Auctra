import { describe, expect, it } from 'vitest'
import { parseFailRunRequest } from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixtureById } from './helpers'

describe('ingestion contract v1 fail run validation', () => {
  it('accepts the source-retry-exhausted fixture', () => {
    const payload = loadFixtureById('fail.source-retry-exhausted')
    expect(parseFailRunRequest(payload)).toEqual({ ok: true, data: payload })
  })
})
