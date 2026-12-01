import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildTestApp } from '../helpers/buildTestApp'
import { expectSuccessEnvelope } from '../helpers/envelope'
import { loginAsCreatedGroupMember, loginAsGroup } from '../helpers/rbac'
import { approveThroughSeededWorkflow } from '../helpers/approvalFlow'
import {
  bearerHeader,
  registerScraper,
  type RegisteredScraper
} from '../helpers/scraperAuth'
import * as s3Client from '../../src/infra/s3'
import { getBaanknetSourceId } from '../helpers/cataloguePersistence'
import {
  legacyIngestionAssetStorageKey,
  slugIngestionRecordKey
} from '../../src/modules/ingestion/ingestionAssetKey.service'

const runStartFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/run-start.valid-targeted.json'
    ),
    'utf8'
  )
)

const batchSingleFixture = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      'contracts/ingestion/v1/fixtures/batch.valid-single-record.json'
    ),
    'utf8'
  )
)

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('ingestion asset uploads', () => {
  let app: Awaited<ReturnType<typeof buildTestApp>>
  let scraper: RegisteredScraper
  let crawlRunId: string
  let opsAuth: Record<string, string>
  let legalAuth: Record<string, string>
  let bankAuth: Record<string, string>
  let financeAuth: Record<string, string>

  beforeAll(async () => {
    vi.spyOn(s3Client, 'ensureS3BucketExists').mockResolvedValue(undefined)
    vi.spyOn(s3Client, 'createPresignedPutUrl').mockResolvedValue(
      'http://localhost:9000/auctra-storage/test-upload'
    )
    vi.spyOn(s3Client, 'headObjectByteSize').mockResolvedValue(128)

    app = await buildTestApp()
    scraper = await registerScraper(app, await getBaanknetSourceId(app.prisma))
    opsAuth = await loginAsGroup(app, 'PROPERTY_OPERATIONS')
    legalAuth = (await loginAsCreatedGroupMember(app, 'LEGAL')).headers
    bankAuth = (await loginAsCreatedGroupMember(app, 'BANK')).headers
    financeAuth = (await loginAsCreatedGroupMember(app, 'FINANCE')).headers

    const startResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: runStartFixture
    })
    expectSuccessEnvelope(startResponse, 201)
    crawlRunId = startResponse.json().data.crawlRunId
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await app.close()
  })

  it('mints uploadUrl and completes asset for an open crawl run', async () => {
    const checksumSha256 = sha256Hex(Buffer.alloc(128, 1))
    const recordKey = `BAANKNET:asset-${randomUUID().slice(0, 8)}`

    const uploadResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 128,
        checksumSha256
      }
    })

    expectSuccessEnvelope(uploadResponse, 201)
    const uploadBody = uploadResponse.json().data
    expect(uploadBody.uploadRequired).toBe(true)
    expect(uploadBody.status).toBe('PENDING')

    const completeResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetId: uploadBody.assetId,
        byteSize: 128,
        checksumSha256
      }
    })

    expectSuccessEnvelope(completeResponse, 200)
    expect(completeResponse.json().data.status).toBe('COMPLETED')

    const stored = await app.prisma.ingestionAssetUpload.findUniqueOrThrow({
      where: { id: uploadBody.assetId }
    })
    expect(stored.status).toBe('COMPLETED')
    expect(uploadBody.storageKey).toBe(
      `ingestion/baanknet/${slugIngestionRecordKey(recordKey)}/documents/notice.pdf`
    )
  })

  it('reuses the same storage key and asset id when reminting the same file', async () => {
    const checksumSha256 = sha256Hex(Buffer.alloc(96, 4))
    const recordKey = `BAANKNET:remint-${randomUUID().slice(0, 8)}`
    const payload = {
      assetKind: 'DOCUMENT',
      crawlRunId,
      recordKey,
      originalFilename: 'notice.pdf',
      mimeType: 'application/pdf',
      byteSize: 96,
      checksumSha256
    }

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload
    })
    expectSuccessEnvelope(first, 201)
    const firstBody = first.json().data
    expect(firstBody.uploadRequired).toBe(true)

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload
    })
    expectSuccessEnvelope(second, 200)
    const secondBody = second.json().data

    expect(secondBody.assetId).toBe(firstBody.assetId)
    expect(secondBody.storageKey).toBe(firstBody.storageKey)
    expect(secondBody.uploadRequired).toBe(true)
    expect(secondBody.status).toBe('PENDING')
    expect(
      await app.prisma.ingestionAssetUpload.count({
        where: { storageKey: firstBody.storageKey }
      })
    ).toBe(1)

    const reminted = await app.prisma.ingestionAssetUpload.findUniqueOrThrow({
      where: { id: firstBody.assetId }
    })
    expect(reminted.status).toBe('PENDING')
  })

  it('rejects batch records that reference incomplete asset uploads', async () => {
    const checksumSha256 = sha256Hex(Buffer.alloc(64, 2))
    const recordKey = `BAANKNET:pending-${randomUUID().slice(0, 8)}`
    const pendingUploadResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'SOURCE_SNAPSHOT',
        crawlRunId,
        recordKey,
        originalFilename: 'source-snapshot.json',
        mimeType: 'application/json',
        byteSize: 64,
        checksumSha256
      }
    })
    expectSuccessEnvelope(pendingUploadResponse, 201)
    const pendingUpload = pendingUploadResponse.json().data

    const record = {
      ...batchSingleFixture.records[0],
      recordKey,
      sourceRecordId: recordKey.split(':')[1],
      sourceSnapshot: {
        storageBucket: pendingUpload.storageBucket,
        storageKey: pendingUpload.storageKey,
        checksumSha256,
        byteSize: 64,
        mimeType: 'application/json',
        originalFilename: 'source-snapshot.json'
      }
    }

    const batchResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${crawlRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId: `asset-validation-${randomUUID()}`,
        records: [record]
      }
    })

    expectSuccessEnvelope(batchResponse, 201)
    const result = batchResponse.json().data.results[0]
    expect(result.status).toBe('INVALID')
    expect(result.errors[0]?.code).toBe('ASSET_UPLOAD_NOT_COMPLETED')
  })

  it('persists property documents after upload, batch, and review approval', async () => {
    const sourceRecordId = `BN-ASSET-DOC-${randomUUID().slice(0, 8)}`
    const recordKey = `BAANKNET:${sourceRecordId}`
    const checksumSha256 = sha256Hex(Buffer.alloc(128, 3))

    const startResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...runStartFixture,
        clientRunId: randomUUID()
      }
    })
    expectSuccessEnvelope(startResponse, 201)
    const docFlowRunId = startResponse.json().data.crawlRunId

    const uploadResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId: docFlowRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 128,
        checksumSha256
      }
    })
    expectSuccessEnvelope(uploadResponse, 201)
    const uploadBody = uploadResponse.json().data

    const completeResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetId: uploadBody.assetId,
        byteSize: 128,
        checksumSha256
      }
    })
    expectSuccessEnvelope(completeResponse, 200)

    const batchResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${docFlowRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId: `asset-doc-flow-${randomUUID()}`,
        records: [
          {
            ...batchSingleFixture.records[0],
            recordKey,
            sourceRecordId,
            documents: [
              {
                documentType: 'NOTICE',
                originalFilename: 'notice.pdf',
                mimeType: 'application/pdf',
                checksumSha256,
                storageBucket: uploadBody.storageBucket,
                storageKey: uploadBody.storageKey,
                byteSize: 128
              }
            ]
          }
        ]
      }
    })
    expectSuccessEnvelope(batchResponse, 201)
    expect(batchResponse.json().data.results[0].status).toBe('VALID')

    const candidate = await app.prisma.ingestionCandidate.findFirstOrThrow({
      where: { sourceRecordId, status: 'DRAFT' }
    })
    const reviewCase = await app.prisma.reviewCase.findUniqueOrThrow({
      where: { id: candidate.reviewCaseId! }
    })

    await approveThroughSeededWorkflow(app, {
      reviewCaseId: reviewCase.id,
      version: reviewCase.version,
      opsAuth,
      legalAuth,
      bankAuth,
      financeAuth
    })

    const propertyDocument = await app.prisma.propertyDocument.findFirstOrThrow(
      {
        where: {
          storageBucket: uploadBody.storageBucket,
          storageKey: uploadBody.storageKey
        }
      }
    )
    expect(propertyDocument.documentType).toBe('NOTICE')
    expect(propertyDocument.originalFilename).toBe('notice.pdf')
    expect(Number(propertyDocument.byteSize)).toBe(128)
    expect(propertyDocument.reviewStatus).toBe('APPROVED')
    expect(propertyDocument.isPublic).toBe(false)
  })

  it('skips PUT when a completed asset matches checksum and size on a later run', async () => {
    const sourceRecordId = `BN-DEDUP-${randomUUID().slice(0, 8)}`
    const recordKey = `BAANKNET:${sourceRecordId}`
    const checksumSha256 = sha256Hex(Buffer.alloc(128, 5))
    const mintPayload = {
      assetKind: 'DOCUMENT' as const,
      crawlRunId,
      recordKey,
      originalFilename: 'notice.pdf',
      mimeType: 'application/pdf',
      byteSize: 128,
      checksumSha256
    }

    const firstMint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: mintPayload
    })
    expectSuccessEnvelope(firstMint, 201)
    const firstBody = firstMint.json().data

    const completeResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetId: firstBody.assetId,
        byteSize: 128,
        checksumSha256
      }
    })
    expectSuccessEnvelope(completeResponse, 200)

    const laterRun = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...runStartFixture,
        clientRunId: randomUUID()
      }
    })
    expectSuccessEnvelope(laterRun, 201)
    const laterRunId = laterRun.json().data.crawlRunId
    const putCallsBeforeReuse = vi.mocked(s3Client.createPresignedPutUrl).mock
      .calls.length

    const reuseMint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...mintPayload,
        crawlRunId: laterRunId
      }
    })
    expectSuccessEnvelope(reuseMint, 200)
    const reuseBody = reuseMint.json().data
    expect(reuseBody.uploadRequired).toBe(false)
    expect(reuseBody.status).toBe('COMPLETED')
    expect(reuseBody.uploadUrl).toBeNull()
    expect(reuseBody.assetId).toBe(firstBody.assetId)
    expect(reuseBody.storageKey).toBe(firstBody.storageKey)
    expect(vi.mocked(s3Client.createPresignedPutUrl).mock.calls.length).toBe(
      putCallsBeforeReuse
    )

    const stored = await app.prisma.ingestionAssetUpload.findUniqueOrThrow({
      where: { id: firstBody.assetId }
    })
    expect(stored.status).toBe('COMPLETED')
    expect(stored.crawlRunId).toBe(crawlRunId)

    const batchResponse = await app.inject({
      method: 'POST',
      url: `/api/v1/ingestion/runs/${laterRunId}/batches`,
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        ...batchSingleFixture,
        batchId: `asset-dedup-${randomUUID()}`,
        records: [
          {
            ...batchSingleFixture.records[0],
            recordKey,
            sourceRecordId,
            documents: [
              {
                documentType: 'NOTICE',
                originalFilename: 'notice.pdf',
                mimeType: 'application/pdf',
                checksumSha256,
                storageBucket: reuseBody.storageBucket,
                storageKey: reuseBody.storageKey,
                byteSize: 128
              }
            ]
          }
        ]
      }
    })
    expectSuccessEnvelope(batchResponse, 201)
    expect(batchResponse.json().data.results[0].status).toBe('VALID')
  })

  it('presigns overwrite when the same filename has a new checksum', async () => {
    const recordKey = `BAANKNET:BN-OVERWRITE-${randomUUID().slice(0, 8)}`
    const firstChecksum = sha256Hex(Buffer.alloc(128, 6))
    const secondChecksum = sha256Hex(Buffer.alloc(128, 7))

    const firstMint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 128,
        checksumSha256: firstChecksum
      }
    })
    expectSuccessEnvelope(firstMint, 201)
    const firstBody = firstMint.json().data

    const completeResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetId: firstBody.assetId,
        byteSize: 128,
        checksumSha256: firstChecksum
      }
    })
    expectSuccessEnvelope(completeResponse, 200)

    const overwriteMint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 128,
        checksumSha256: secondChecksum
      }
    })
    expectSuccessEnvelope(overwriteMint, 200)
    const overwriteBody = overwriteMint.json().data
    expect(overwriteBody.uploadRequired).toBe(true)
    expect(overwriteBody.status).toBe('PENDING')
    expect(overwriteBody.assetId).toBe(firstBody.assetId)
    expect(overwriteBody.storageKey).toBe(firstBody.storageKey)

    const stored = await app.prisma.ingestionAssetUpload.findUniqueOrThrow({
      where: { id: firstBody.assetId }
    })
    expect(stored.status).toBe('PENDING')
    expect(stored.checksumSha256).toBe(secondChecksum)
  })

  it('takes over a stale pending upload after the URL expires', async () => {
    const recordKey = `BAANKNET:BN-STALE-${randomUUID().slice(0, 8)}`
    const checksumSha256 = sha256Hex(Buffer.alloc(128, 8))

    const firstMint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 128,
        checksumSha256
      }
    })
    expectSuccessEnvelope(firstMint, 201)
    const firstBody = firstMint.json().data

    await app.prisma.ingestionAssetUpload.update({
      where: { id: firstBody.assetId },
      data: { expiresAt: new Date(Date.now() - 1000) }
    })

    const takeover = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: {
        'content-type': 'application/json',
        ...bearerHeader(scraper.credential.keyId, scraper.credential.secret),
        'idempotency-key': randomUUID()
      },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 128,
        checksumSha256
      }
    })
    expectSuccessEnvelope(takeover, 200)
    const takeoverBody = takeover.json().data
    expect(takeoverBody.uploadRequired).toBe(true)
    expect(takeoverBody.assetId).toBe(firstBody.assetId)
    expect(takeoverBody.storageKey).toBe(firstBody.storageKey)
  })

  it('looks up completed assets by etag across crawl runs', async () => {
    const recordKey = `BAANKNET:BN-LOOKUP-${randomUUID().slice(0, 8)}`
    const checksumSha256 = sha256Hex(Buffer.alloc(128, 9))
    const etag = '"6f5c2762564465347a8e81fb941445d7"'
    const authHeaders = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    }

    const mint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        assetKind: 'PHOTO',
        crawlRunId,
        recordKey,
        originalFilename: '648413.jpg',
        mimeType: 'image/jpeg',
        byteSize: 128,
        checksumSha256,
        etag
      }
    })
    expectSuccessEnvelope(mint, 201)
    const minted = mint.json().data

    const complete = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        assetId: minted.assetId,
        byteSize: 128,
        checksumSha256
      }
    })
    expectSuccessEnvelope(complete, 200)

    const laterRun = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/runs',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        ...runStartFixture,
        clientRunId: randomUUID()
      }
    })
    expectSuccessEnvelope(laterRun, 201)
    const laterRunId = laterRun.json().data.crawlRunId

    const lookup = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/lookup',
      headers: authHeaders,
      payload: {
        crawlRunId: laterRunId,
        recordKey,
        files: [
          {
            originalFilename: '648413.jpg',
            assetKind: 'PHOTO',
            mimeType: 'image/jpeg',
            etag
          },
          {
            originalFilename: 'notice.pdf',
            assetKind: 'DOCUMENT',
            mimeType: 'application/pdf',
            etag: 'new-file-etag'
          }
        ]
      }
    })
    expectSuccessEnvelope(lookup, 200)
    const files = lookup.json().data.files
    expect(files[0]).toMatchObject({
      originalFilename: '648413.jpg',
      decision: 'REUSE',
      storageKey: minted.storageKey,
      checksumSha256
    })
    expect(files[1]).toMatchObject({
      originalFilename: 'notice.pdf',
      decision: 'NEED_DOWNLOAD',
      storageKey: null
    })

    const reuseMint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        assetKind: 'PHOTO',
        crawlRunId: laterRunId,
        recordKey,
        originalFilename: '648413.jpg',
        mimeType: 'image/jpeg',
        byteSize: 128,
        checksumSha256,
        etag: 'changed-but-same-bytes'
      }
    })
    expectSuccessEnvelope(reuseMint, 200)
    expect(reuseMint.json().data.uploadRequired).toBe(false)

    const stored = await app.prisma.ingestionAssetUpload.findUniqueOrThrow({
      where: { id: minted.assetId }
    })
    expect(stored.etag).toBe('changed-but-same-bytes')
  })

  it('does not reuse lookup when only the filename matches', async () => {
    const recordKey = `BAANKNET:BN-LOOKUP-MISS-${randomUUID().slice(0, 8)}`
    const checksumSha256 = sha256Hex(Buffer.alloc(64, 10))
    const authHeaders = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    }

    const mint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        assetKind: 'DOCUMENT',
        crawlRunId,
        recordKey,
        originalFilename: 'notice.pdf',
        mimeType: 'application/pdf',
        byteSize: 64,
        checksumSha256,
        etag: 'etag-v1'
      }
    })
    expectSuccessEnvelope(mint, 201)
    await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        assetId: mint.json().data.assetId,
        byteSize: 64,
        checksumSha256
      }
    })

    const lookup = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/lookup',
      headers: authHeaders,
      payload: {
        crawlRunId,
        recordKey,
        files: [
          {
            originalFilename: 'notice.pdf',
            assetKind: 'DOCUMENT',
            mimeType: 'application/pdf',
            etag: 'etag-v2'
          }
        ]
      }
    })
    expectSuccessEnvelope(lookup, 200)
    expect(lookup.json().data.files[0].decision).toBe('NEED_DOWNLOAD')
  })

  it('keeps reusing a file stored under the old dot-less key', async () => {
    const recordKey = `BAANKNET:BN-LEGACY-${randomUUID().slice(0, 8)}`
    const checksumSha256 = sha256Hex(Buffer.alloc(128, 11))
    const etag = 'legacy-etag'
    const authHeaders = {
      'content-type': 'application/json',
      ...bearerHeader(scraper.credential.keyId, scraper.credential.secret)
    }
    const file = {
      assetKind: 'DOCUMENT',
      originalFilename: 'saleNotice',
      mimeType: 'application/pdf'
    } as const

    const mint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        ...file,
        crawlRunId,
        recordKey,
        byteSize: 128,
        checksumSha256,
        etag
      }
    })
    expectSuccessEnvelope(mint, 201)
    const minted = mint.json().data
    expect(minted.storageKey).toMatch(/\/saleNotice\.legacyetag\.pdf$/)

    const complete = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/complete',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: { assetId: minted.assetId, byteSize: 128, checksumSha256 }
    })
    expectSuccessEnvelope(complete, 200)

    // Stored before the extension fix: same file under the old `.e` key.
    const legacyKey = legacyIngestionAssetStorageKey({
      sourceCode: 'BAANKNET',
      recordKey,
      ...file,
      etag
    })
    expect(legacyKey).toMatch(/\/saleNotice\.legacyetag\.e$/)
    await app.prisma.ingestionAssetUpload.update({
      where: { id: minted.assetId },
      data: { storageKey: legacyKey! }
    })

    const lookup = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/lookup',
      headers: authHeaders,
      payload: { crawlRunId, recordKey, files: [{ ...file, etag }] }
    })
    expectSuccessEnvelope(lookup, 200)
    expect(lookup.json().data.files[0]).toMatchObject({
      decision: 'REUSE',
      storageKey: legacyKey
    })

    const remint = await app.inject({
      method: 'POST',
      url: '/api/v1/ingestion/assets/uploadUrl',
      headers: { ...authHeaders, 'idempotency-key': randomUUID() },
      payload: {
        ...file,
        crawlRunId,
        recordKey,
        byteSize: 128,
        checksumSha256,
        etag
      }
    })
    expectSuccessEnvelope(remint, 200)
    expect(remint.json().data).toMatchObject({
      assetId: minted.assetId,
      storageKey: legacyKey,
      uploadRequired: false
    })
  })
})
