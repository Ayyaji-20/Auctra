import { describe, expect, it } from 'vitest'
import {
  buildIngestionAssetStorageKey,
  legacyIngestionAssetStorageKey,
  sanitizeIngestionAssetFilename,
  slugIngestionRecordKey
} from '../../../src/modules/ingestion/ingestionAssetKey.service'

describe('ingestionAssetKey.service', () => {
  it('slugIngestionRecordKey encodes record key segments safely', () => {
    expect(slugIngestionRecordKey('BAANKNET:295517')).toBe('BAANKNET__295517')
  })

  it('sanitizeIngestionAssetFilename keeps stable filenames for overwrite', () => {
    expect(
      sanitizeIngestionAssetFilename(
        'notice.pdf',
        'DOCUMENT',
        'application/pdf'
      )
    ).toBe('notice.pdf')
    expect(
      sanitizeIngestionAssetFilename(
        'source-snapshot.json',
        'SOURCE_SNAPSHOT',
        'application/json'
      )
    ).toBe('source-snapshot.json')
  })

  it('buildIngestionAssetStorageKey uses fixed filename under record folder', () => {
    const key = buildIngestionAssetStorageKey({
      sourceCode: 'BAANKNET',
      recordKey: 'BAANKNET:295517',
      assetKind: 'DOCUMENT',
      originalFilename: 'notice.pdf',
      mimeType: 'application/pdf'
    })

    expect(key).toBe('ingestion/baanknet/BAANKNET__295517/documents/notice.pdf')
  })

  it('buildIngestionAssetStorageKey keeps the display name and separates same names by etag', () => {
    const first = buildIngestionAssetStorageKey({
      sourceCode: 'BAANKNET',
      recordKey: 'BAANKNET:298867',
      assetKind: 'PHOTO',
      originalFilename: 'Image (1).jpg',
      mimeType: 'image/jpeg',
      etag: '"00254a27af5cef0c"'
    })
    const second = buildIngestionAssetStorageKey({
      sourceCode: 'BAANKNET',
      recordKey: 'BAANKNET:298867',
      assetKind: 'PHOTO',
      originalFilename: 'Image (1).jpg',
      mimeType: 'image/jpeg',
      etag: '"1958ad357880f074"'
    })

    expect(first).toBe(
      'ingestion/baanknet/BAANKNET__298867/photos/Image_1_.00254a27af5cef0c.jpg'
    )
    expect(second).not.toBe(first)
    expect(second).toContain('Image_1_')
  })

  it('buildIngestionAssetStorageKey uses photo and snapshot folders', () => {
    expect(
      buildIngestionAssetStorageKey({
        sourceCode: 'BAANKNET',
        recordKey: 'BAANKNET:295517',
        assetKind: 'PHOTO',
        originalFilename: 'photo.jpg',
        mimeType: 'image/jpeg'
      })
    ).toBe('ingestion/baanknet/BAANKNET__295517/photos/photo.jpg')

    expect(
      buildIngestionAssetStorageKey({
        sourceCode: 'BAANKNET',
        recordKey: 'BAANKNET:295517',
        assetKind: 'SOURCE_SNAPSHOT',
        originalFilename: 'source-snapshot.json',
        mimeType: 'application/json'
      })
    ).toBe('ingestion/baanknet/BAANKNET__295517/snapshots/source-snapshot.json')
  })

  it('adds the extension from the mime type when the name has no dot', () => {
    expect(
      sanitizeIngestionAssetFilename('report', 'DOCUMENT', 'application/pdf')
    ).toBe('report.pdf')
    expect(
      sanitizeIngestionAssetFilename(
        'report',
        'DOCUMENT',
        'application/x-unknown'
      )
    ).toBe('report.bin')
  })

  it('legacyIngestionAssetStorageKey rebuilds the old key only for dot-less names', () => {
    const input = {
      sourceCode: 'BAANKNET',
      recordKey: 'BAANKNET:295517',
      assetKind: 'DOCUMENT' as const,
      mimeType: 'application/pdf'
    }
    expect(
      legacyIngestionAssetStorageKey({ ...input, originalFilename: 'report' })
    ).toBe('ingestion/baanknet/BAANKNET__295517/documents/report.t')
    expect(
      legacyIngestionAssetStorageKey({
        ...input,
        originalFilename: 'notice.pdf'
      })
    ).toBeNull()
  })
})
