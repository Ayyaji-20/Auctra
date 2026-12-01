import { describe, expect, it } from 'vitest'
import {
  parseIngestionDocumentMetadata,
  parsePersistableDocumentMetadata
} from '../../../../src/modules/ingestion/contracts/v1/document'

describe('ingestion document metadata schema', () => {
  it('accepts legacy type alias for documentType', () => {
    const parsed = parseIngestionDocumentMetadata({
      type: 'NOTICE',
      storageKey: 'secret/path/notice.pdf'
    })

    expect(parsed).toEqual({
      documentType: 'NOTICE',
      storageKey: 'secret/path/notice.pdf'
    })
  })

  it('accepts review-display metadata with url only', () => {
    const parsed = parseIngestionDocumentMetadata({
      documentType: 'PHOTO',
      url: 'https://example.invalid/photo.jpg'
    })

    expect(parsed).toEqual({
      documentType: 'PHOTO',
      url: 'https://example.invalid/photo.jpg'
    })
  })

  it('accepts isPrimary without treating it as persistable storage', () => {
    const parsed = parseIngestionDocumentMetadata({
      documentType: 'PHOTO',
      url: 'https://example.invalid/photo.jpg',
      isPrimary: true
    })

    expect(parsed).toEqual({
      documentType: 'PHOTO',
      url: 'https://example.invalid/photo.jpg',
      isPrimary: true
    })
  })

  it('requires storage fields for persistable metadata', () => {
    expect(
      parsePersistableDocumentMetadata({
        documentType: 'NOTICE',
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        checksumSha256: 'a'.repeat(64),
        storageBucket: 'auctra-ingestion',
        storageKey: 'baanknet/notice.pdf',
        byteSize: 1024,
        isPrimary: true
      })
    ).toMatchObject({
      documentType: 'NOTICE',
      byteSize: 1024,
      isPrimary: true
    })

    expect(
      parsePersistableDocumentMetadata({
        documentType: 'NOTICE',
        url: 'https://example.invalid/notice.pdf'
      })
    ).toBeNull()
  })
})
