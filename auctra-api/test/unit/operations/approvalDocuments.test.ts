import { describe, expect, it, vi } from 'vitest'
import { BadRequestError } from '../../../src/http/errors'
import {
  approvalPreviewSource,
  buildApprovalDocumentPreviews,
  assertDocumentDecisionsMatch,
  defaultDocumentIsPublic,
  documentsForApprovalPersist,
  persistableDocumentsFromUnknown
} from '../../../src/modules/operations/reviewCases/approval/approvalDocuments'
import type { IngestionRecord } from '../../../src/modules/ingestion/contracts/v1/record'
import {
  persistableNotice,
  persistablePhoto
} from '../../helpers/persistableDocuments'

const photo = persistablePhoto('unit-photo')
const notice = persistableNotice('unit-notice')

vi.mock('../../../src/infra/s3', () => ({
  presignGetUrlOrNull: vi.fn(async () => 'https://example.invalid/preview.pdf')
}))

function recordWithDocuments(documents: unknown[]): IngestionRecord {
  return { documents } as IngestionRecord
}

describe('approvalDocuments', () => {
  it('preserves auction references in document previews for UI grouping', async () => {
    const references = [
      {
        subjectScope: 'AUCTION' as const,
        sourceAuctionId: '368955',
        sourceDocumentId: 'auction-doc',
        sourceUrl: 'https://example.invalid/source.pdf'
      }
    ]
    const previews = await buildApprovalDocumentPreviews({
      documents: [{ ...notice, sourceReferences: references }]
    })
    expect(previews[0]?.sourceReferences).toEqual(references)
  })
  it('defaults PHOTO to public and other types to private', () => {
    expect(defaultDocumentIsPublic('PHOTO')).toBe(true)
    expect(defaultDocumentIsPublic('photo')).toBe(true)
    expect(defaultDocumentIsPublic('NOTICE')).toBe(false)
    expect(defaultDocumentIsPublic('SALE_NOTICE')).toBe(false)
  })

  it('applies defaults and checksum overrides for persist', () => {
    const persisted = documentsForApprovalPersist(
      [photo, notice],
      'listing-1',
      [{ checksumSha256: photo.checksumSha256, isPublic: false }]
    )

    expect(persisted).toEqual([
      {
        ...photo,
        sourceListingId: 'listing-1',
        reviewStatus: 'APPROVED',
        isPublic: false
      },
      {
        ...notice,
        sourceListingId: 'listing-1',
        reviewStatus: 'APPROVED',
        isPublic: false
      }
    ])
  })

  it('rejects unknown and duplicate checksums', () => {
    const record = recordWithDocuments([photo])

    expect(() =>
      assertDocumentDecisionsMatch(record, [
        { checksumSha256: notice.checksumSha256, isPublic: true }
      ])
    ).toThrow(BadRequestError)

    expect(() =>
      assertDocumentDecisionsMatch(record, [
        { checksumSha256: photo.checksumSha256, isPublic: true },
        { checksumSha256: photo.checksumSha256, isPublic: false }
      ])
    ).toThrow(BadRequestError)
  })

  it('prefers persistable normalized documents for preview', () => {
    const normalized = { documents: [photo] }
    const raw = { documents: [notice] }

    expect(approvalPreviewSource(normalized, raw)).toBe(normalized)
    expect(persistableDocumentsFromUnknown(normalized)).toEqual([photo])
    expect(approvalPreviewSource({ documents: [] }, raw)).toBe(raw)
  })
})
