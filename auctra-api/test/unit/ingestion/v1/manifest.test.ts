import { describe, expect, it } from 'vitest'
import {
  computeAggregateChecksum,
  computeFixtureSha256,
  CONTRACTS_V1_ROOT,
  V1_LIMITS
} from '../../../../src/modules/ingestion/contracts/v1'
import { loadManifest } from './helpers'
import { existsSync } from 'fs'
import { join } from 'path'

describe('ingestion contract v1 manifest', () => {
  const manifest = loadManifest()

  it('lists contract version 1.0 and limits', () => {
    expect(manifest.contractVersion).toBe('1.0')
    expect(manifest.limits).toEqual({
      maxBatchRecords: V1_LIMITS.maxBatchRecords,
      maxBodyBytes: V1_LIMITS.maxBodyBytes,
      ingestionAsset: V1_LIMITS.ingestionAsset
    })
  })

  it('lists every fixture file and schema artifact', () => {
    for (const fixture of manifest.fixtures) {
      expect(existsSync(join(CONTRACTS_V1_ROOT, fixture.path))).toBe(true)
    }

    for (const schemaPath of Object.values(manifest.schemas)) {
      expect(existsSync(join(CONTRACTS_V1_ROOT, schemaPath))).toBe(true)
    }
  })

  it('stores per-fixture sha256 hashes that match file contents', () => {
    for (const fixture of manifest.fixtures) {
      expect(fixture.sha256).toBe(computeFixtureSha256(fixture.path))
    }
  })

  it('matches the aggregate checksum', () => {
    expect(manifest.checksum).toBe(computeAggregateChecksum(manifest.fixtures))
  })
})
