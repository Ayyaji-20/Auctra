import { describe, expect, it } from 'vitest'
import {
  ENVELOPE_ERROR_CODES,
  parseRunStartRequest
} from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixtureById } from './helpers'

describe('ingestion contract v1 run start validation', () => {
  it('accepts the targeted run-start fixture', () => {
    const payload = loadFixtureById('run-start.valid-targeted')
    expect(parseRunStartRequest(payload)).toEqual({
      ok: true,
      data: payload
    })
  })

  it('rejects unsupported contract versions deterministically', () => {
    const payload = loadFixtureById('run-start.unsupported-version')
    const result = parseRunStartRequest(payload)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe(
        ENVELOPE_ERROR_CODES.UNSUPPORTED_CONTRACT_VERSION
      )
      expect(result.details[0]?.path).toBe('contractVersion')
    }
  })

  it('rejects malformed envelopes with field paths', () => {
    const payload = loadFixtureById('run-start.malformed-envelope')
    const result = parseRunStartRequest(payload)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe(ENVELOPE_ERROR_CODES.MALFORMED_ENVELOPE)
      expect(result.details.length).toBeGreaterThan(0)
    }
  })

  it('parses run-start replay fixtures identically on second parse', () => {
    const payload = loadFixtureById('run-start.replay-exact')
    const first = parseRunStartRequest(payload)
    const second = parseRunStartRequest(payload)
    expect(second).toEqual(first)
  })
})
