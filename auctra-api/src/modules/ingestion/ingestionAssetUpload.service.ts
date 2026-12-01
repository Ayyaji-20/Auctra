import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { findCrawlRunByIdAndScraperWithSourceCode } from '../../dao/crawlRun.dao'
import {
  findAssetUploadByIdAndScraper,
  findAssetUploadByScraperStorage,
  findAssetUploadByStorage,
  findCompletedAssetByRecordChecksum,
  updateIngestionAssetUploadById,
  upsertIngestionAssetUploadByStorage
} from '../../dao/ingestionAssetUpload.dao'
import { canonicalRequestHash } from '../../shared/canonicalHash'
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnprocessableEntityError
} from '../../http/errors'
import {
  INGESTION_ASSET_ENDPOINTS,
  INGESTION_ASSET_UPLOAD,
  buildIngestionAssetUploadExpiresAt,
  isAllowedIngestionAssetMimeType,
  maxBytesForIngestionAssetKind
} from './ingestionAsset.constants'
import type { ScraperPrincipal } from '../../lib/principal'
import { env } from '../../config/env'
import {
  createPresignedPutUrl,
  ensureS3BucketExists,
  headObjectByteSize
} from '../../infra/s3'
import type {
  CompleteIngestionAssetUploadBody,
  IngestionAssetCompleteOut,
  IngestionAssetUploadUrlOut,
  MintIngestionAssetUploadUrlBody
} from '../../schemas/ingestionAsset'
import { formatIsoUtcTimestamp } from '../../shared/dates'
import {
  ingestionAssetCompleteResponseSchema,
  ingestionAssetUploadUrlResponseSchema
} from './contracts/v1/assetUpload'
import {
  beginInProgressIdempotency,
  checkIdempotencyKey,
  completeClaimedIdempotency,
  persistCompletedIdempotency,
  type IdempotencyRequest
} from './idempotencyRecord.service'
import { buildIngestionAssetStorageKey } from './ingestionAssetKey.service'
import { isOpenRun } from './crawlRunLifecycle'
import { normalizeIngestionAssetEtag } from './ingestionAssetEtag'

async function assertOpenCrawlRunForScraper(
  fastify: FastifyInstance,
  crawlRunId: string,
  scraperId: string
) {
  const run = await findCrawlRunByIdAndScraperWithSourceCode(
    fastify.prisma,
    crawlRunId,
    scraperId
  )
  if (!run) {
    throw new NotFoundError('Crawl run not found', 'RUN_NOT_FOUND')
  }
  if (!isOpenRun(run)) {
    throw new ConflictError('Crawl run is closed', 'RUN_CLOSED')
  }
  return run
}

function assertUploadRequestLimits(body: MintIngestionAssetUploadUrlBody) {
  const maxBytes = maxBytesForIngestionAssetKind(body.assetKind)
  if (body.byteSize > maxBytes) {
    throw new BadRequestError(
      `byteSize exceeds ${maxBytes} bytes for ${body.assetKind}`,
      'ASSET_TOO_LARGE'
    )
  }
  if (!isAllowedIngestionAssetMimeType(body.assetKind, body.mimeType)) {
    throw new BadRequestError(
      `mimeType is not allowed for ${body.assetKind}`,
      'ASSET_MIME_NOT_ALLOWED'
    )
  }
}

type StoredAssetUpload = NonNullable<
  Awaited<ReturnType<typeof findAssetUploadByStorage>>
>

function assertAssetKeyOwnership(
  existing: StoredAssetUpload,
  body: MintIngestionAssetUploadUrlBody,
  sourceId: string
) {
  if (
    existing.scraper.sourceId !== sourceId ||
    existing.recordKey !== body.recordKey ||
    existing.assetKind !== body.assetKind
  ) {
    throw new ConflictError(
      'Ingestion asset storage key is already in use',
      'ASSET_STORAGE_KEY_CONFLICT'
    )
  }
}

function isReusableCompletedAsset(
  existing: StoredAssetUpload,
  body: MintIngestionAssetUploadUrlBody
) {
  return (
    existing.status === 'COMPLETED' &&
    existing.checksumSha256 === body.checksumSha256 &&
    Number(existing.byteSize) === body.byteSize
  )
}

function buildReuseMintResponse(
  existing: StoredAssetUpload
): IngestionAssetUploadUrlOut {
  return {
    assetId: existing.id,
    storageBucket: existing.storageBucket,
    storageKey: existing.storageKey,
    uploadRequired: false,
    uploadUrl: null,
    uploadMethod: null,
    uploadHeaders: null,
    expiresAt: null,
    status: 'COMPLETED'
  }
}

function buildPendingMintResponse(input: {
  assetId: string
  storageBucket: string
  storageKey: string
  uploadUrl: string
  mimeType: string
  expiresAt: Date
}): IngestionAssetUploadUrlOut {
  return {
    assetId: input.assetId,
    storageBucket: input.storageBucket,
    storageKey: input.storageKey,
    uploadRequired: true,
    uploadUrl: input.uploadUrl,
    uploadMethod: INGESTION_ASSET_UPLOAD.httpMethod,
    uploadHeaders: {
      'Content-Type': input.mimeType
    },
    expiresAt: formatIsoUtcTimestamp(input.expiresAt),
    status: 'PENDING'
  }
}

async function persistPendingMint(
  fastify: FastifyInstance,
  input: {
    existingAsset: StoredAssetUpload | null
    assetId: string
    runId: string
    scraperId: string
    body: MintIngestionAssetUploadUrlBody
    storageBucket: string
    storageKey: string
    expiresAt: Date
    idempotency: IdempotencyRequest
    response: IngestionAssetUploadUrlOut
    statusCode: 200 | 201
  }
) {
  const { existingAsset, body } = input
  const etag = normalizeIngestionAssetEtag(body.etag)
  await fastify.prisma.$transaction(async (tx) => {
    await upsertIngestionAssetUploadByStorage(tx, {
      storageBucket: input.storageBucket,
      storageKey: input.storageKey,
      create: {
        id: input.assetId,
        crawlRunId: input.runId,
        scraperId: input.scraperId,
        recordKey: body.recordKey,
        assetKind: body.assetKind,
        storageBucket: input.storageBucket,
        storageKey: input.storageKey,
        checksumSha256: body.checksumSha256,
        byteSize: BigInt(body.byteSize),
        mimeType: body.mimeType,
        originalFilename: body.originalFilename,
        sourceUrl: body.sourceUrl ?? null,
        etag,
        status: 'PENDING',
        expiresAt: input.expiresAt
      },
      update: {
        checksumSha256: body.checksumSha256,
        byteSize: BigInt(body.byteSize),
        mimeType: body.mimeType,
        originalFilename: body.originalFilename,
        sourceUrl: body.sourceUrl ?? null,
        ...(etag ? { etag } : {}),
        status: 'PENDING',
        completedAt: null,
        expiresAt: input.expiresAt,
        scraperId: input.scraperId,
        ...(existingAsset?.status === 'PENDING'
          ? { crawlRunId: input.runId }
          : {})
      }
    })

    await persistCompletedIdempotency(
      tx,
      input.idempotency,
      input.response,
      input.statusCode
    )
  })
}

export async function mintIngestionAssetUploadUrl(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  idempotencyKey: string,
  body: MintIngestionAssetUploadUrlBody,
  rawBody: unknown
): Promise<{ data: IngestionAssetUploadUrlOut; statusCode: number }> {
  const scraperId = principal.scraperId
  const idempotency: IdempotencyRequest = {
    scraperId,
    endpointKey: INGESTION_ASSET_ENDPOINTS.uploadUrl,
    idempotencyKey,
    requestHash: canonicalRequestHash(rawBody)
  }
  assertUploadRequestLimits(body)

  const replay = await checkIdempotencyKey(
    fastify.prisma,
    idempotency,
    ingestionAssetUploadUrlResponseSchema
  )
  if (replay) {
    return { data: replay, statusCode: 200 }
  }

  const run = await assertOpenCrawlRunForScraper(
    fastify,
    body.crawlRunId,
    scraperId
  )

  await ensureS3BucketExists()

  const storageBucket = env.S3_BUCKET
  const storageKey = buildIngestionAssetStorageKey({
    sourceCode: run.source.code,
    recordKey: body.recordKey,
    assetKind: body.assetKind,
    originalFilename: body.originalFilename,
    mimeType: body.mimeType,
    etag: body.etag
  })

  const existingAtKey = await findAssetUploadByStorage(
    fastify.prisma,
    storageBucket,
    storageKey
  )
  const checksumMatch = existingAtKey
    ? null
    : await findCompletedAssetByRecordChecksum(fastify.prisma, {
        sourceId: principal.sourceId,
        recordKey: body.recordKey,
        assetKind: body.assetKind,
        originalFilename: body.originalFilename,
        checksumSha256: body.checksumSha256
      })
  const existingAsset =
    existingAtKey ??
    (checksumMatch && isReusableCompletedAsset(checksumMatch, body)
      ? checksumMatch
      : null)

  if (existingAsset) {
    assertAssetKeyOwnership(existingAsset, body, principal.sourceId)
  }

  if (existingAsset && isReusableCompletedAsset(existingAsset, body)) {
    const etag = normalizeIngestionAssetEtag(body.etag)
    const response = buildReuseMintResponse(existingAsset)
    await fastify.prisma.$transaction(async (tx) => {
      if (etag && etag !== existingAsset.etag) {
        await updateIngestionAssetUploadById(tx, existingAsset.id, { etag })
      }
      await persistCompletedIdempotency(tx, idempotency, response, 200)
    })
    return { data: response, statusCode: 200 }
  }

  const expiresAt = buildIngestionAssetUploadExpiresAt(
    env.INGESTION_UPLOAD_URL_TTL_SEC
  )
  const assetId = existingAsset?.id ?? randomUUID()
  const statusCode = existingAsset ? 200 : 201

  const uploadUrl = await createPresignedPutUrl({
    bucket: storageBucket,
    key: storageKey,
    mimeType: body.mimeType,
    expiresInSec: env.INGESTION_UPLOAD_URL_TTL_SEC
  })

  const response = buildPendingMintResponse({
    assetId,
    storageBucket,
    storageKey,
    uploadUrl,
    mimeType: body.mimeType,
    expiresAt
  })

  await persistPendingMint(fastify, {
    existingAsset,
    assetId,
    runId: run.id,
    scraperId,
    body,
    storageBucket,
    storageKey,
    expiresAt,
    idempotency,
    response,
    statusCode
  })

  return { data: response, statusCode }
}

async function findOwnedAssetUpload(
  fastify: FastifyInstance,
  scraperId: string,
  body: CompleteIngestionAssetUploadBody
) {
  if (body.assetId) {
    const asset = await findAssetUploadByIdAndScraper(
      fastify.prisma,
      body.assetId,
      scraperId
    )
    if (!asset) {
      throw new NotFoundError('Ingestion asset not found', 'ASSET_NOT_FOUND')
    }
    return asset
  }

  const asset = await findAssetUploadByScraperStorage(
    fastify.prisma,
    scraperId,
    body.storageBucket!,
    body.storageKey!
  )
  if (!asset) {
    throw new NotFoundError('Ingestion asset not found', 'ASSET_NOT_FOUND')
  }
  return asset
}

function buildCompleteResponse(
  asset: {
    id: string
    storageBucket: string
    storageKey: string
    checksumSha256: string
    byteSize: bigint
    completedAt: Date | null
    updatedAt: Date
  },
  completedAt?: Date
): IngestionAssetCompleteOut {
  const resolvedCompletedAt =
    completedAt ?? asset.completedAt ?? asset.updatedAt
  return {
    assetId: asset.id,
    storageBucket: asset.storageBucket,
    storageKey: asset.storageKey,
    status: 'COMPLETED',
    byteSize: Number(asset.byteSize),
    checksumSha256: asset.checksumSha256,
    completedAt: formatIsoUtcTimestamp(resolvedCompletedAt)
  }
}

export async function completeIngestionAssetUpload(
  fastify: FastifyInstance,
  principal: ScraperPrincipal,
  idempotencyKey: string,
  body: CompleteIngestionAssetUploadBody,
  rawBody: unknown
): Promise<{ data: IngestionAssetCompleteOut; statusCode: number }> {
  const scraperId = principal.scraperId
  const idempotency: IdempotencyRequest = {
    scraperId,
    endpointKey: INGESTION_ASSET_ENDPOINTS.complete,
    idempotencyKey,
    requestHash: canonicalRequestHash(rawBody)
  }

  const replay = await checkIdempotencyKey(
    fastify.prisma,
    idempotency,
    ingestionAssetCompleteResponseSchema
  )
  if (replay) {
    return { data: replay, statusCode: 200 }
  }

  const asset = await findOwnedAssetUpload(fastify, scraperId, body)

  if (asset.status === 'COMPLETED') {
    const response = buildCompleteResponse(asset)
    await fastify.prisma.$transaction((tx) =>
      persistCompletedIdempotency(tx, idempotency, response, 200)
    )
    return { data: response, statusCode: 200 }
  }

  if (body.checksumSha256 && body.checksumSha256 !== asset.checksumSha256) {
    throw new UnprocessableEntityError(
      'checksumSha256 does not match the minted upload',
      'ASSET_CHECKSUM_MISMATCH'
    )
  }

  const objectByteSize = await headObjectByteSize(
    asset.storageBucket,
    asset.storageKey
  )
  if (objectByteSize === null) {
    throw new UnprocessableEntityError(
      'Uploaded object was not found in storage',
      'ASSET_OBJECT_NOT_FOUND'
    )
  }

  const expectedByteSize = body.byteSize ?? Number(asset.byteSize)
  if (objectByteSize !== expectedByteSize) {
    throw new UnprocessableEntityError(
      'Uploaded object size does not match the declared byteSize',
      'ASSET_BYTE_SIZE_MISMATCH'
    )
  }

  const completedAt = new Date()
  const response = buildCompleteResponse(
    { ...asset, byteSize: BigInt(objectByteSize) },
    completedAt
  )

  await fastify.prisma.$transaction(async (tx) => {
    const claimed = await beginInProgressIdempotency(tx, idempotency)

    await updateIngestionAssetUploadById(tx, asset.id, {
      status: 'COMPLETED',
      completedAt,
      byteSize: BigInt(objectByteSize)
    })

    await completeClaimedIdempotency(tx, claimed, response, 200)
  })

  return { data: response, statusCode: 200 }
}
