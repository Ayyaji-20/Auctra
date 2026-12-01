import { describe, expect, it } from 'vitest'
import { canReuseLookupAsset } from '../../../src/modules/ingestion/ingestionAssetLookup.service'
import { normalizeIngestionAssetEtag } from '../../../src/modules/ingestion/ingestionAssetEtag'

describe('normalizeIngestionAssetEtag', () => {
  it('strips quotes and weak prefixes', () => {
    expect(
      normalizeIngestionAssetEtag('"6f5c2762564465347a8e81fb941445d7"')
    ).toBe('6f5c2762564465347a8e81fb941445d7')
    expect(normalizeIngestionAssetEtag('W/"abc123"')).toBe('abc123')
    expect(normalizeIngestionAssetEtag('  abc123  ')).toBe('abc123')
  })

  it('returns null for empty or missing values', () => {
    expect(normalizeIngestionAssetEtag(null)).toBeNull()
    expect(normalizeIngestionAssetEtag(undefined)).toBeNull()
    expect(normalizeIngestionAssetEtag('   ')).toBeNull()
    expect(normalizeIngestionAssetEtag('""')).toBeNull()
  })
})

describe('canReuseLookupAsset', () => {
  it('reuses only when both etags match after normalize', () => {
    expect(
      canReuseLookupAsset(
        '6f5c2762564465347a8e81fb941445d7',
        '"6f5c2762564465347a8e81fb941445d7"'
      )
    ).toBe(true)
    expect(canReuseLookupAsset('etag-v1', 'etag-v2')).toBe(false)
    expect(canReuseLookupAsset(null, 'etag-v1')).toBe(false)
    expect(canReuseLookupAsset('etag-v1', null)).toBe(false)
  })
})
