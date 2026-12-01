import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import * as s3Client from '../../src/infra/s3'
import { repairHiddenDocumentFlags } from '../../src/modules/operations/candidates/hiddenDocumentRepair'
import { buildTestApp, type TestApp } from '../helpers/buildTestApp'
import { expectErrorEnvelope, expectSuccessEnvelope } from '../helpers/envelope'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
import { loginAsGroup } from '../helpers/rbac'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'

function readFixture(name: string) {
  return JSON.parse(
    readFileSync(
      path.join(process.cwd(), 'contracts/ingestion/v1/fixtures', name),
      'utf8'
    )
  )
}

const runStartFixture = readFixture('run-start.valid-targeted.json')
const batchSingleFixture = readFixture('batch.valid-single-record.json')

type CandidateDetail = {
  candidate: {
    id: string
    version: number
    documents: Array<{
      checksumSha256: string
      sourceOrigin: string
      originalFilename: string
    }>
  }
}

const BYTE_SIZE = 256

function sha256Hex(seed: string): string {
  return createHash('sha256').update(seed).digest('hex')
}

/**
 * Admin document upload (upload-url → client PUT to S3 → complete) and soft hide/restore.
 * S3 itself is not needed: the "uploaded object size" lookup is stubbed per test.
 */
describe('operations candidate documents', () => {
  let app!: TestApp
  let scraper!: RegisteredScraper
  let opsAuth!: Record<string, string>
  let publisherAuth!: Record<string, string>

  beforeAll(async () => {
    app = await buildTestApp()
    scraper = await registerScraper(app, await getBaanknetSourceId(app.prisma))
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    publisherAuth = await loginAsGroup(app, 'PROPERTY_PUBLISHER')
    vi.spyOn(s3Client, 'ensureS3BucketExists').mockResolvedValue(undefined)
    vi.spyOn(s3Client, 'createPresignedPutUrl').mockResolvedValue(
      'https://s3.test/presigned-put'
    )
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await app.close()
  })

  async function ingestDraftCandidate(): Promise<{
    id: string
    version: number
  }> {
    const sourceRecordId = `BN-DOC-${randomUUID().slice(0, 8)}`
    const base = batchSingleFixture.records[0]
    const auth = bearerHeader(
      scraper.credential.keyId,
      scraper.credential.secret
    )
    const run = expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: '/api/v1/ingestion/runs',
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: { ...runStartFixture, clientRunId: randomUUID() }
      }),
      201
    ).data as { crawlRunId: string }
    expectSuccessEnvelope(
      await app.inject({
        method: 'POST',
        url: `/api/v1/ingestion/runs/${run.crawlRunId}/batches`,
        headers: { ...auth, 'idempotency-key': randomUUID() },
        payload: {
          ...batchSingleFixture,
          batchId: `batch-doc-${randomUUID().slice(0, 8)}`,
          records: [
            {
              ...base,
              recordKey: `BAANKNET:${sourceRecordId}`,
              sourceRecordId,
              property: {
                ...base.property,
                address: {
                  ...base.property.address,
                  line1: `source address ${sourceRecordId}`
                }
              }
            }
          ]
        }
      }),
      201
    )
    return app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' },
      select: { id: true, version: true }
    })
  }

  function mintUpload(
    candidate: { id: string; version: number },
    checksumSha256: string,
    auth = opsAuth
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/operations/candidates/${candidate.id}/documents/upload-url`,
      headers: auth,
      payload: {
        version: candidate.version,
        assetKind: 'DOCUMENT',
        originalFilename: 'sale-notice.pdf',
        mimeType: 'application/pdf',
        byteSize: BYTE_SIZE,
        checksumSha256
      }
    })
  }

  function completeUpload(
    candidate: { id: string; version: number },
    assetId: string,
    checksumSha256: string
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/operations/candidates/${candidate.id}/documents/complete`,
      headers: opsAuth,
      payload: {
        version: candidate.version,
        assetId,
        checksumSha256,
        byteSize: BYTE_SIZE
      }
    })
  }

  async function uploadDocument(
    candidate: { id: string; version: number },
    checksumSha256 = sha256Hex(randomUUID())
  ) {
    const minted = expectSuccessEnvelope(
      await mintUpload(candidate, checksumSha256),
      200
    ).data as { assetId: string; uploadMethod: string }
    vi.spyOn(s3Client, 'headObjectByteSize').mockResolvedValue(BYTE_SIZE)
    const detail = expectSuccessEnvelope(
      await completeUpload(candidate, minted.assetId, checksumSha256),
      200
    ).data as CandidateDetail
    return { checksumSha256, detail }
  }

  it('uploads an admin document onto the candidate', async () => {
    const candidate = await ingestDraftCandidate()
    const { checksumSha256, detail } = await uploadDocument(candidate)

    expect(detail.candidate.version).toBe(candidate.version + 1)
    expect(detail.candidate.documents).toContainEqual(
      expect.objectContaining({
        checksumSha256,
        sourceOrigin: 'ADMIN',
        originalFilename: 'sale-notice.pdf'
      })
    )
    const asset = await app.prisma.ingestionAssetUpload.findFirstOrThrow({
      where: { checksumSha256 }
    })
    expect(asset.status).toBe('COMPLETED')
    const audit = await app.prisma.auditEvent.findFirst({
      where: { targetId: candidate.id, action: 'CANDIDATE_DOCUMENT_UPLOADED' }
    })
    expect(audit).not.toBeNull()
  })

  it('rejects completion when the stored object is missing or the wrong size', async () => {
    const candidate = await ingestDraftCandidate()
    const checksumSha256 = sha256Hex(randomUUID())
    const minted = expectSuccessEnvelope(
      await mintUpload(candidate, checksumSha256),
      200
    ).data as { assetId: string }

    vi.spyOn(s3Client, 'headObjectByteSize').mockResolvedValue(null)
    expectErrorEnvelope(
      await completeUpload(candidate, minted.assetId, checksumSha256),
      422,
      'ASSET_OBJECT_NOT_FOUND'
    )

    vi.spyOn(s3Client, 'headObjectByteSize').mockResolvedValue(BYTE_SIZE + 1)
    expectErrorEnvelope(
      await completeUpload(candidate, minted.assetId, checksumSha256),
      422,
      'ASSET_BYTE_SIZE_MISMATCH'
    )

    const unchanged = await app.prisma.ingestionCandidate.findUniqueOrThrow({
      where: { id: candidate.id }
    })
    expect(unchanged.version).toBe(candidate.version)
  })

  it('rejects a stale candidate version and users without review rights', async () => {
    const candidate = await ingestDraftCandidate()
    const checksumSha256 = sha256Hex(randomUUID())

    expectErrorEnvelope(
      await mintUpload(
        { id: candidate.id, version: candidate.version + 3 },
        checksumSha256
      ),
      409,
      'VERSION_CONFLICT'
    )
    expectErrorEnvelope(
      await mintUpload(candidate, checksumSha256, publisherAuth),
      403,
      'FORBIDDEN'
    )
  })

  it('hides and restores a document without deleting it', async () => {
    const candidate = await ingestDraftCandidate()
    const { checksumSha256, detail } = await uploadDocument(candidate)

    const setVisibility = (version: number, isDeleted: boolean) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}/documents/${checksumSha256}/visibility`,
        headers: opsAuth,
        payload: { version, isDeleted }
      })

    const hidden = expectSuccessEnvelope(
      await setVisibility(detail.candidate.version, true),
      200
    ).data as CandidateDetail
    expect(
      hidden.candidate.documents.map((document) => document.checksumSha256)
    ).not.toContain(checksumSha256)

    const restored = expectSuccessEnvelope(
      await setVisibility(hidden.candidate.version, false),
      200
    ).data as CandidateDetail
    expect(
      restored.candidate.documents.map((document) => document.checksumSha256)
    ).toContain(checksumSha256)

    const actions = await app.prisma.auditEvent.findMany({
      where: {
        targetId: candidate.id,
        action: {
          in: ['CANDIDATE_DOCUMENT_HIDDEN', 'CANDIDATE_DOCUMENT_RESTORED']
        }
      },
      orderBy: { createdAt: 'asc' },
      select: { action: true }
    })
    expect(actions.map((row) => row.action)).toEqual([
      'CANDIDATE_DOCUMENT_HIDDEN',
      'CANDIDATE_DOCUMENT_RESTORED'
    ])
  })

  it('hides a shared file only on the listing where it was hidden', async () => {
    const hiddenOn = await ingestDraftCandidate()
    const other = await ingestDraftCandidate()
    const { checksumSha256, detail } = await uploadDocument(hiddenOn)
    await uploadDocument(other, checksumSha256)

    expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${hiddenOn.id}/documents/${checksumSha256}/visibility`,
        headers: opsAuth,
        payload: { version: detail.candidate.version, isDeleted: true }
      }),
      200
    )

    const otherDetail = expectSuccessEnvelope(
      await app.inject({
        method: 'GET',
        url: `/api/v1/operations/candidates/${other.id}`,
        headers: opsAuth
      }),
      200
    ).data as CandidateDetail
    expect(
      otherDetail.candidate.documents.map((document) => document.checksumSha256)
    ).toContain(checksumSha256)
  })

  it('repairs uploads hidden on other listings by the old checksum-wide hide', async () => {
    const hiddenOn = await ingestDraftCandidate()
    const other = await ingestDraftCandidate()
    const { checksumSha256, detail } = await uploadDocument(hiddenOn)
    await uploadDocument(other, checksumSha256)
    expectSuccessEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${hiddenOn.id}/documents/${checksumSha256}/visibility`,
        headers: opsAuth,
        payload: { version: detail.candidate.version, isDeleted: true }
      }),
      200
    )
    // What the old hide did: flag the file on every listing.
    await app.prisma.ingestionAssetUpload.updateMany({
      where: { checksumSha256 },
      data: { isDeleted: true }
    })

    await repairHiddenDocumentFlags(app.prisma)

    const uploads = await app.prisma.ingestionAssetUpload.findMany({
      where: { checksumSha256 },
      select: { recordKey: true, isDeleted: true }
    })
    const keys = await app.prisma.ingestionCandidate.findMany({
      where: { id: { in: [hiddenOn.id, other.id] } },
      select: { id: true, recordKey: true }
    })
    const flagOf = (id: string) =>
      uploads.find(
        (row) =>
          row.recordKey === keys.find((item) => item.id === id)!.recordKey
      )!.isDeleted
    expect(flagOf(hiddenOn.id)).toBe(true)
    expect(flagOf(other.id)).toBe(false)
  })

  it('returns 404 for a checksum that is not on the candidate', async () => {
    const candidate = await ingestDraftCandidate()
    expectErrorEnvelope(
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/operations/candidates/${candidate.id}/documents/${sha256Hex('unknown')}/visibility`,
        headers: opsAuth,
        payload: { version: candidate.version, isDeleted: true }
      }),
      404,
      'DOCUMENT_NOT_FOUND'
    )
  })
})
