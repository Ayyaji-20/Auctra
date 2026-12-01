import { describe, expect, it } from 'vitest'
import {
  parseBatchRequest,
  parseCompleteRunRequest,
  parseFailRunRequest,
  parseRunStartRequest,
  validateRecord
} from '../../../../src/modules/ingestion/contracts/v1'
import { loadFixture, loadManifest } from './helpers'

describe('ingestion contract v1 manifest fixtures', () => {
  const manifest = loadManifest()

  for (const fixture of manifest.fixtures) {
    it(`${fixture.id} → ${fixture.expect}`, () => {
      const payload = loadFixture(fixture.path)

      switch (fixture.kind) {
        case 'record': {
          const result = validateRecord(payload)
          if (fixture.expect === 'valid') {
            expect(result.status).toBe('VALID')
          } else {
            expect(result.status).toBe('INVALID')
          }
          return
        }
        case 'batch': {
          const result = parseBatchRequest(payload)
          if (fixture.expect === 'valid') {
            expect(result.ok).toBe(true)
            if (fixture.id === 'batch.valid-mixed-records' && result.ok) {
              expect(
                result.data.recordResults.map((entry) => entry.status)
              ).toEqual(['VALID', 'INVALID'])
            }
            if (fixture.id === 'batch.all-invalid-records' && result.ok) {
              expect(
                result.data.recordResults.map((entry) => entry.status)
              ).toEqual(['INVALID', 'INVALID'])
            }
            return
          }

          expect(result.ok).toBe(false)
          if (!result.ok && fixture.expect.startsWith('envelope:')) {
            expect(result.code).toBe(fixture.expect.replace('envelope:', ''))
          }
          return
        }
        case 'runStart': {
          const result = parseRunStartRequest(payload)
          if (fixture.expect === 'valid') {
            expect(result.ok).toBe(true)
            return
          }

          expect(result.ok).toBe(false)
          if (!result.ok && fixture.expect.startsWith('envelope:')) {
            expect(result.code).toBe(fixture.expect.replace('envelope:', ''))
          }
          return
        }
        case 'complete':
          expect(parseCompleteRunRequest(payload).ok).toBe(
            fixture.expect === 'valid'
          )
          return
        case 'fail':
          expect(parseFailRunRequest(payload).ok).toBe(
            fixture.expect === 'valid'
          )
          return
        default:
          throw new Error(`Unsupported fixture kind: ${fixture.kind}`)
      }
    })
  }
})
